import type { Document, Operation, Remote } from './index.js'
import {
  check,
  chunkSize,
  collector,
  createService,
  day,
  full,
  fingerprint,
  formerly,
  judge,
  limits,
  longKey,
  references,
  rulesOf,
  type Former,
  type Principal,
  type Result,
  type Rules,
  type ServiceOptions,
} from './service.js'
import { visible } from './rules.js'
export { demoCredentials } from './service.js'
export type { Principal, Rules, Write } from './service.js'
export type { Grants } from './rules.js'

type Query = (text: string, values?: any[]) => Promise<{ rows: any[] }>
type Client = {
  query: Query
  release(error?: any): void
  on?(event: 'notification' | 'error' | 'end', listener: (value: any) => void): unknown
  off?(event: 'error', listener: (value: any) => void): unknown
}
// The Pool of `pg` and of the packages with the same interface.
export type Pool = { query: Query; connect(): Promise<Client> }
// The function that `postgres` returns.
export type Sql = {
  unsafe(text: string, values?: any[]): PromiseLike<any>
  reserve(): Promise<{ unsafe(text: string, values?: any[]): PromiseLike<any>; release(): void }>
  listen(
    channel: string,
    notify: (payload: string) => void,
    connected: () => void,
  ): Promise<{ unlisten(): Promise<void> }>
}
// PGlite has this interface. Implement it to use any other driver.
export type Driver = {
  query: Query
  transaction<T>(work: (tx: { query: Query }) => Promise<T>): Promise<T>
  // Without it the server looks for the changes of other processes every two seconds. A driver
  // that connects again after a failure calls `notify` without a payload.
  listen?(channel: string, notify: (payload?: string) => void): Promise<() => unknown>
}
// A table that already exists. Other programs can keep reading and writing it.
export type Source = {
  // With its schema, unless it is in `public`.
  from: string
  // The column with the workspace of each row, or the one workspace that has all of them.
  workspace: string | { name: string }
  // The fields of the document, or a list if they are called like the columns.
  columns: readonly string[] | Readonly<Record<string, string>>
  // The field with the primary key. The default is `id`.
  key?: string
}
export type Tables<P extends Principal = Principal> = Record<string, Rules<P> | (Rules<P> & Source)>
export type SchemaOptions = {
  schema?: string
  tables?: Tables<any>
  // Connected devices hear of a change through LISTEN and NOTIFY. Set it to false behind a pooler
  // that shares connections between transactions, or when a database commits so often that NOTIFY
  // slows it down. The server then looks for changes every two seconds.
  listen?: boolean
}
export type ServerOptions<P extends Principal = Principal> = Omit<ServiceOptions<P>, 'tables'> &
  SchemaOptions & {
    pool: Pool | Sql | Driver
    tables?: Tables<P>
    // Set to false to run the statements of `schema()` yourself.
    setup?: boolean
  }

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'
// A name without a schema would depend on the search path of whoever changes the table.
const qualified = (table: string) =>
  (table.includes('.') ? table : 'public.' + table).split('.').map(quote).join('.')
const literal = (text: string) => "'" + text.replaceAll("'", "''") + "'"
const stringify = JSON.stringify
// Postgres text cannot hold these. Documents are JSON, where both are escaped.
const plain = (text: string) => !/[\0\ud800-\udfff]/u.test(text)
// An index has no space for longer keys.
const longest = 2000
// Each workspace assigns its revisions in the order of the commits. A reader that has seen one
// never misses an earlier one from a transaction that was still open. The workspaces share 1,024
// locks, because one transaction can change rows of all of them.
const slot = (w: string) => `hashtext(${w}) & 1023`
const lockOf = (schema: string, slot: string) => `pg_advisory_xact_lock(hashtext(${schema}), ${slot})`
const patience = (time: string) => `set_config('lock_timeout', '${time}', true)`
// The same value has the same text, whatever the settings of the program that writes it are.
const format = `SET timezone = 'UTC' SET datestyle = 'ISO' SET intervalstyle = 'postgres'
SET extra_float_digits = 1 SET bytea_output = 'hex'`

const events = ['insert', 'update', 'delete', 'truncate'] as const
const triggersOf = (schema: string, table: string) =>
  events.map((event) => `${schema}_${table}_${event}`)
const rowsOf = (schema: string, table: string) => quote(schema) + '.' + quote(table + '_rows')
function mapping(schema: string, table: string, source: Source) {
  const { from, workspace, columns, key = 'id' } = source
  if (!/^[\w-]{1,32}$/.test(table)) throw Error(`Use a short name without symbols instead of ${table}`)
  const fields: Record<string, string> = Array.isArray(columns)
    ? Object.fromEntries(columns.map((c) => [c, c]))
    : { ...(columns as Record<string, string>) }
  if (!Object.hasOwn(fields, key)) throw Error(`Add ${key} to the columns of ${table}`)
  if (new Set(Object.values(fields)).size < Object.keys(fields).length)
    throw Error(`Two fields of ${table} have the same column`)
  return {
    table,
    from: qualified(from),
    key,
    fields,
    column: typeof workspace === 'string' ? workspace : undefined,
    space: typeof workspace === 'string' ? '' : workspace.name,
    rows: rowsOf(schema, table),
    definition: stringify([from, workspace, key, fields]),
    triggers: triggersOf(schema, table),
  }
}
const mappings = ({ schema = 'quarkstore', tables = {} }: SchemaOptions) =>
  Object.entries(tables).flatMap(([table, options]) =>
    'from' in options ? [mapping(schema, table, options)] : [],
  )

// Raise it whenever the statements below change.
const versionOf = ({ listen }: SchemaOptions) => (listen === false ? '1 quiet' : '1')
// Each group runs in a transaction of its own, so that Sync never holds two tables of an app.
function statements(options: SchemaOptions): string[][] {
  const { schema = 'quarkstore', listen } = options
  if (!/^[a-z_][a-z0-9_]{0,20}$/.test(schema)) throw Error('Use a short lowercase name for the schema')
  const S = quote(schema)
  const revision = `nextval('${S}.revisions')`
  const text = 'text COLLATE "C" NOT NULL'
  const lock = (slot: string) => lockOf(literal(schema), slot)
  const notify = (w: string, from = '') =>
    listen === false ? '' : `PERFORM pg_notify('${schema}', ${w})${from};`
  const own = 'x = pg_current_xact_id()'
  const fields = `(SELECT fields FROM ${S}.rules r WHERE r.t = d.t)`
  const former = `CASE WHEN ${fields} IS NULL OR d.v IS NULL THEN d.former ELSE ${S}.former(d.former, d.v, ${fields}) END`
  const live = `format('%I.%I', '${schema}', `
  const base = [
    `CREATE SCHEMA IF NOT EXISTS ${S}`,
    `CREATE SEQUENCE IF NOT EXISTS ${S}.revisions`,
    `CREATE TABLE IF NOT EXISTS ${S}.docs(w ${text}, t ${text}, k ${text}, v json, former json,
  rev bigint NOT NULL, PRIMARY KEY(w, t, k))`,
    `CREATE UNIQUE INDEX IF NOT EXISTS docs_rev ON ${S}.docs(w, rev)`,
    `CREATE TABLE IF NOT EXISTS ${S}.receipts(w ${text}, u ${text}, id ${text}, digest text NOT NULL,
  rev bigint NOT NULL, created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(w, u, id))`,
    `CREATE INDEX IF NOT EXISTS receipts_created ON ${S}.receipts(w, created)`,
    `CREATE TABLE IF NOT EXISTS ${S}.spaces(w ${text} PRIMARY KEY, live bigint NOT NULL DEFAULT 0,
  receipts bigint NOT NULL DEFAULT 0, discarded bigint)`,
    `CREATE TABLE IF NOT EXISTS ${S}.files(w ${text}, h ${text}, size bigint NOT NULL,
  complete boolean NOT NULL, modified timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(w, h))`,
    `CREATE TABLE IF NOT EXISTS ${S}.chunks(w ${text}, h ${text}, start bigint NOT NULL,
  data bytea NOT NULL, PRIMARY KEY(w, h, start))`,
    `CREATE TABLE IF NOT EXISTS ${S}.histories(n integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id text NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS ${S}.restores(n integer NOT NULL, w ${text}, rev bigint NOT NULL,
  PRIMARY KEY(n, w))`,
    `CREATE TABLE IF NOT EXISTS ${S}.sources(t ${text} PRIMARY KEY, definition text NOT NULL,
  arguments text[], ready boolean NOT NULL DEFAULT false)`,
    // The fields that ever were in a read rule of a table.
    `CREATE TABLE IF NOT EXISTS ${S}.rules(t ${text} PRIMARY KEY, fields text[] NOT NULL)`,
    // What the open transactions changed. Nothing stays in these two after a commit.
    `CREATE UNLOGGED TABLE IF NOT EXISTS ${S}.dirty(x xid8 NOT NULL, w ${text}, t ${text}, k ${text}, v json,
  PRIMARY KEY(x, w, t, k))`,
    `CREATE UNLOGGED TABLE IF NOT EXISTS ${S}.open(x xid8 PRIMARY KEY)`,
    `INSERT INTO ${S}.histories(id) SELECT gen_random_uuid() WHERE NOT EXISTS (SELECT FROM ${S}.histories)`,
    // Call it once after restoring a backup.
    `CREATE OR REPLACE FUNCTION ${S}.restored() RETURNS void LANGUAGE sql AS $quark$
  WITH h AS (INSERT INTO ${S}.histories(id) VALUES (gen_random_uuid()) RETURNING n)
  INSERT INTO ${S}.restores SELECT h.n, d.w, max(d.rev) FROM h, ${S}.docs d GROUP BY h.n, d.w
$quark$`,
    // The values that the fields of a read rule had before.
    `CREATE OR REPLACE FUNCTION ${S}.former(json, json, text[]) RETURNS json LANGUAGE sql IMMUTABLE AS $quark$
  SELECT json_object_agg(f, (SELECT json_agg(DISTINCT e) FROM (
    SELECT jsonb_array_elements(coalesce(($1->f)::jsonb, '[]')) AS e
    UNION ALL
    SELECT jsonb_array_elements(CASE jsonb_typeof(x) WHEN 'array' THEN x ELSE jsonb_build_array(x) END)
  ) each))
  FROM unnest($3) f, LATERAL (SELECT coalesce(($2->f)::jsonb, 'null') AS x) value
$quark$`,
    // Gives the changes of a transaction their revisions. It runs once, while the transaction
    // commits, and takes the locks in one order so that two transactions never wait for each other.
    `CREATE OR REPLACE FUNCTION ${S}.committed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $quark$
BEGIN
  PERFORM ${lock('n')} FROM (SELECT DISTINCT ${slot('w')} AS n FROM ${S}.dirty WHERE x = NEW.x ORDER BY n) slots;
  INSERT INTO ${S}.docs AS d (w, t, k, v, rev) SELECT w, t, k, v, ${revision} FROM ${S}.dirty WHERE x = NEW.x
  ON CONFLICT (w, t, k) DO UPDATE SET v = excluded.v, rev = excluded.rev,
    former = ${former}
  WHERE d.v::text IS DISTINCT FROM excluded.v::text;
  ${notify('w', ` FROM (SELECT DISTINCT w FROM ${S}.dirty WHERE x = NEW.x) spaces`)}
  DELETE FROM ${S}.dirty WHERE x = NEW.x;
  DELETE FROM ${S}.open WHERE x = NEW.x;
  RETURN NULL;
END $quark$`,
    `DO $quark$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid = '${S}.open'::regclass) THEN
    CREATE CONSTRAINT TRIGGER committed AFTER INSERT ON ${S}.open DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION ${S}.committed();
  END IF;
END $quark$`,
    `CREATE OR REPLACE FUNCTION ${S}.truncated() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $quark$
BEGIN
  UPDATE ${S}.dirty SET v = NULL WHERE ${own} AND t = TG_ARGV[0];
  INSERT INTO ${S}.dirty SELECT pg_current_xact_id(), w, t, k FROM ${S}.docs WHERE t = TG_ARGV[0] AND v IS NOT NULL
  ON CONFLICT DO NOTHING;
  INSERT INTO ${S}.open VALUES (pg_current_xact_id()) ON CONFLICT DO NOTHING;
  RETURN NULL;
END $quark$`,
    // Records the rows that a statement changed, as they are now. One statement can change a row
    // several times, and the triggers of its parts do not run in the order of the changes. The
    // arguments are the table, its number, the operator that compares keys, the names, fields and
    // numbers of the columns, and the workspace. The first two columns are the key and the workspace.
    `CREATE OR REPLACE FUNCTION ${S}.changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
${format} AS $quark$
DECLARE
  c record;
  before text;
  after text;
  changes text;
  n bigint;
  live text := ${live}TG_ARGV[0] || '_rows');
BEGIN
  -- An INSERT with ON CONFLICT runs the triggers of both of its events.
  IF TG_OP = 'DELETE' THEN PERFORM FROM old_rows LIMIT 1; ELSE PERFORM FROM new_rows LIMIT 1; END IF;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- A column keeps its number for as long as the table exists. A restored table has the same names.
  SELECT max(name) FILTER (WHERE i = 1) AS id, max(name) FILTER (WHERE i = 2) AS space,
    string_agg('o.' || name, ', ' ORDER BY i) FILTER (WHERE i > 2) AS before,
    string_agg('n.' || name, ', ' ORDER BY i) FILTER (WHERE i > 2) AS after,
    string_agg('n.' || name || ' AS ' || field, ', ' ORDER BY i) FILTER (WHERE i > 2) AS fields
  INTO c FROM (
    SELECT u.i, quote_ident(u.field) AS field, quote_ident(a.attname) AS name
    FROM unnest(TG_ARGV[3]::text[], TG_ARGV[4]::text[], TG_ARGV[5]::int2[]) WITH ORDINALITY u(name, field, number, i)
    JOIN pg_attribute a ON a.attrelid = TG_RELID AND NOT a.attisdropped
      AND CASE WHEN TG_RELID::text = TG_ARGV[1] THEN a.attnum = u.number ELSE a.attname = u.name END
  ) known;
  IF (TG_ARGV[3]::text[])[2] IS NULL THEN
    before := quote_literal(TG_ARGV[6]) || '::text';
    after := before;
  ELSE
    before := 'o.' || c.space || '::text';
    after := 'n.' || c.space || '::text';
  END IF;
  IF c.id IS NULL OR before IS NULL THEN RETURN NULL; END IF;
  IF to_regclass(live) IS NULL OR row_security_active(TG_RELID) OR NOT has_table_privilege(TG_RELID, 'SELECT') THEN
    -- Someone dropped the view, or this role cannot read the rows. Take what the statement wrote.
    changes := format('SELECT DISTINCT ON (e.w, e.k) e.w, e.k, e.v FROM (%s) e ORDER BY e.w, e.k, e.i DESC',
      concat_ws(' UNION ALL ',
        CASE WHEN TG_OP <> 'INSERT' THEN format('SELECT %s AS w, to_jsonb(o.%s)::text AS k, NULL::json AS v, 0 AS i
          FROM old_rows o', before, c.id) END,
        CASE WHEN TG_OP <> 'DELETE' THEN format('SELECT %s AS w, to_jsonb(n.%s)::text AS k,
          (SELECT row_to_json(f.*) FROM (SELECT %s) f) AS v, 1 AS i FROM new_rows n', after, c.id, c.fields) END));
  ELSE
    changes := CASE TG_OP
      WHEN 'INSERT' THEN format('SELECT n.%s AS key, %s AS w FROM new_rows n', c.id, after)
      WHEN 'DELETE' THEN format('SELECT o.%s AS key, %s AS w FROM old_rows o', c.id, before)
      ELSE format('SELECT e.* FROM old_rows o FULL JOIN new_rows n ON o.%1$s OPERATOR(%2$s) n.%1$s%3$s,
        LATERAL (VALUES (o.%1$s, %4$s), (n.%1$s, %5$s)) e(key, w) WHERE ROW(%6$s)::record *<> ROW(%7$s)::record',
        c.id, TG_ARGV[2], CASE WHEN before <> after THEN format(' AND %s = %s', before, after) END, before, after,
        c.before, c.after)
    END;
    -- With an old snapshot a deleted row can still be visible next to the one that replaces it.
    changes := format('SELECT DISTINCT ON (c.w, c.k) c.w, c.k, r.v FROM (
        SELECT DISTINCT e.key, e.w COLLATE "C" AS w, to_jsonb(e.key)::text COLLATE "C" AS k FROM (%s) e
      ) c LEFT JOIN %s r ON r.key OPERATOR(%s) c.key AND r.w = c.w AND r.k = c.k ORDER BY c.w, c.k, age(r.version)',
      changes, live, TG_ARGV[2]);
  END IF;
  -- A stored plan could read the whole table for one row, or look up every row of it.
  EXECUTE format('INSERT INTO ${S}.dirty (x, w, t, k, v) SELECT pg_current_xact_id(), c.w, $1, c.k, c.v FROM (%s) c
    WHERE octet_length(c.w) <= 512 AND octet_length(c.k) <= ${longest}
    ON CONFLICT (x, w, t, k) DO UPDATE SET v = excluded.v', changes) USING TG_ARGV[0];
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n > 0 THEN INSERT INTO ${S}.open VALUES (pg_current_xact_id()) ON CONFLICT DO NOTHING; END IF;
  RETURN NULL;
END $quark$`,
    // They run with the privileges of their owner. Nobody else may attach them to a table.
    `REVOKE ALL ON FUNCTION ${S}.committed(), ${S}.truncated(), ${S}.changed() FROM PUBLIC`,
    // Copies the rows of one workspace that are new or different since the last time. Rows that a
    // policy hides would look deleted, so Postgres reports the policy instead. The last argument
    // is false for a workspace without rows, whose name the column may not be able to hold. Before
    // the first statistics a nested loop looks cheap and would read the table once for each row.
    `CREATE OR REPLACE FUNCTION ${S}.refresh(text, text, boolean) RETURNS void LANGUAGE plpgsql
${format} SET row_security = off SET enable_nestloop = off AS $quark$
DECLARE live text := ${live}$1 || '_rows');
BEGIN
  PERFORM ${lock(slot('$2'))};
  live := format('SELECT r.k, r.v FROM %s r WHERE r.w = $2 AND %s', live, CASE WHEN $3 THEN 'r.space = $2::' || (
    SELECT format_type(atttypid, atttypmod) FROM pg_attribute WHERE attrelid = live::regclass AND attname = 'space'
  ) ELSE 'false' END);
  EXECUTE format($sql$INSERT INTO ${S}.docs AS d (w, t, k, v, rev) SELECT $2, $1, r.k, r.v, ${revision} FROM (%s) r
    ON CONFLICT (w, t, k) DO UPDATE SET v = excluded.v, rev = excluded.rev, former = ${former}
    WHERE d.v::text IS DISTINCT FROM excluded.v::text$sql$, live) USING $1, $2;
  EXECUTE format($sql$UPDATE ${S}.docs d SET v = NULL, rev = ${revision}, former = ${former}
    WHERE d.w = $2 AND d.t = $1 AND d.v IS NOT NULL AND NOT EXISTS (SELECT FROM (%s) r WHERE r.k = d.k)$sql$, live) USING $1, $2;
  ${notify('$2')}
END $quark$`,
    `INSERT INTO ${S}.sources(t, definition, ready) VALUES ('', '${versionOf(options)}', true)
ON CONFLICT (t) DO UPDATE SET definition = excluded.definition`,
  ]
  return [base, ...mappings(options).map((source) => [connect(source)])]

  function connect(source: ReturnType<typeof mapping>) {
    const { table, from, key, fields, column, space, rows, definition, triggers } = source
    const list = (names: (string | undefined)[]) =>
      `ARRAY[${names.map((n) => (n === undefined ? 'NULL' : literal(n))).join(', ')}]::text[]`
    const id = literal(from) + '::regclass'
    const own = `quark_table.${quote(fields[key])}`
    const place = column ? `quark_table.${quote(column)}` : literal(space) + '::text'
    const values = Object.entries(fields).map(
      ([field, c]) => `quark_table.${quote(c)} AS ${quote(field)}`,
    )
    const references = {
      insert: 'NEW TABLE AS new_rows',
      update: 'OLD TABLE AS old_rows NEW TABLE AS new_rows',
      delete: 'OLD TABLE AS old_rows',
      truncate: undefined,
    }
    const create = events.map((event, i) => {
      const rows = references[event]
      const text = `CREATE OR REPLACE TRIGGER ${quote(triggers[i])} AFTER ${event.toUpperCase()} ON ${from}
${rows ? `REFERENCING ${rows} ` : ''}FOR EACH STATEMENT EXECUTE FUNCTION ${S}.${rows ? 'changed' : 'truncated'}(`
      return `  EXECUTE ${literal(text)} || ${rows ? 'list' : literal(literal(table))} || ')';`
    })
    // The lock comes first, so that no other program meets half of this.
    return `DO $quark$
DECLARE
  given text[];
  list text;
BEGIN
  LOCK TABLE ${from} IN SHARE ROW EXCLUSIVE MODE;
  SELECT ARRAY[${literal(table)}, ${id}::oid::text, coalesce((
    -- The equality of the index, which an extension can keep in any schema.
    SELECT quote_ident(s.nspname) || '.' || o.oprname FROM pg_attribute k JOIN pg_type y ON y.oid = k.atttypid
    JOIN pg_opclass p ON p.opcintype = coalesce(nullif(y.typbasetype, 0), y.oid) AND p.opcdefault
    JOIN pg_am m ON m.oid = p.opcmethod AND m.amname = 'btree'
    JOIN pg_amop q ON q.amopfamily = p.opcfamily AND q.amopstrategy = 3
      AND q.amoplefttype = p.opcintype AND q.amoprighttype = p.opcintype
    JOIN pg_operator o ON o.oid = q.amopopr JOIN pg_namespace s ON s.oid = o.oprnamespace
    WHERE k.attrelid = ${id} AND k.attname = ${literal(fields[key])}
  ), 'pg_catalog.='), array_agg(u.name ORDER BY u.i)::text, array_agg(u.field ORDER BY u.i)::text,
    array_agg(a.attnum ORDER BY u.i)::text, ${literal(space)}]
  INTO given FROM unnest(${list([fields[key], column, ...Object.values(fields)])},
    ${list([undefined, undefined, ...Object.keys(fields)])}) WITH ORDINALITY u(name, field, i)
  LEFT JOIN pg_attribute a ON a.attrelid = ${id} AND a.attname = u.name AND NOT a.attisdropped;
  -- Changes can be missing if the triggers are not all there, or if a column has the name of another one.
  INSERT INTO ${S}.sources AS s (t, definition, arguments) VALUES (${literal(table)}, ${literal(definition)}, given)
  ON CONFLICT (t) DO UPDATE SET definition = excluded.definition, arguments = excluded.arguments,
    ready = s.ready AND s.definition = excluded.definition AND s.arguments IS NOT DISTINCT FROM excluded.arguments
      AND (SELECT count(*) = 4 FROM pg_trigger WHERE tgrelid = ${id} AND tgenabled IN ('O', 'A')
        AND tgname = ANY (${list(triggers)}));
  -- The version of each row for its workspace, without the ones that no device can have. Postgres
  -- refuses to drop a column that a view uses, and follows one that is renamed.
  DROP VIEW IF EXISTS ${rows};
  CREATE VIEW ${rows} AS SELECT ${own} AS key, ${place} AS space, quark_key.w, quark_key.k,
    (SELECT row_to_json(quark_fields.*) FROM (SELECT ${values.join(', ')}) quark_fields) AS v, quark_table.xmin AS version
  FROM ${from} quark_table, LATERAL (SELECT ${place}::text AS w, to_jsonb(${own})::text AS k) quark_key
  WHERE octet_length(quark_key.w) <= 512 AND octet_length(quark_key.k) <= ${longest};
  SELECT string_agg(quote_literal(g.argument), ', ' ORDER BY g.i) INTO list
  FROM unnest(given) WITH ORDINALITY g(argument, i);
${create.join('\n')}
END $quark$`
  }
}
/** The SQL that prepares the database, for a migration tool. It can run again at any time. */
export const schema = (options: SchemaOptions = {}) => statements(options).flat().join(';\n') + ';\n'

/** The SQL that disconnects a table. Its rows stay in it, and on the devices. */
export function disconnect(table: string, from: string, { schema = 'quarkstore' } = {}) {
  const S = quote(schema)
  const target = qualified(from)
  return [
    ...triggersOf(schema, table).map((name) => `DROP TRIGGER IF EXISTS ${quote(name)} ON ${target}`),
    `DROP VIEW IF EXISTS ${rowsOf(schema, table)}`,
    `UPDATE ${S}.sources SET definition = '', ready = false WHERE t = ${literal(table)};\n`,
  ].join(';\n')
}

// Runs a transaction on one connection of a pool.
async function onClient<T>(client: Client, work: (tx: { query: Query }) => Promise<T>) {
  let broken: unknown
  // A client of `pg` also reports a lost connection as an event. It would end the process.
  const lost = (error: unknown) => void (broken = error)
  if (client.off) client.on?.('error', lost)
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    // A connection that cannot roll back must not return to the pool.
    await client.query('ROLLBACK').catch((e) => (broken = e))
    throw error
  } finally {
    client.off?.('error', lost)
    client.release(broken)
  }
}
function driverOf(pool: Pool | Sql | Driver): Driver {
  if ('unsafe' in pool) {
    const run =
      (sql: Pick<Sql, 'unsafe'>): Query =>
      async (text, values) => ({ rows: await sql.unsafe(text, values) })
    return {
      query: run(pool),
      async transaction(work) {
        const sql = await pool.reserve()
        return onClient({ query: run(sql), release: () => sql.release() }, work)
      },
      async listen(channel, notify) {
        // It also reports that it listens again after a lost connection.
        const { unlisten } = await pool.listen(channel, notify, () => notify())
        return unlisten
      },
    }
  }
  if ('transaction' in pool)
    return {
      query: (text, values) => pool.query(text, values),
      transaction: (work) =>
        pool.transaction(async (tx) => {
          await tx.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
          return work(tx)
        }),
      listen: pool.listen && ((channel, notify) => pool.listen!(channel, notify)),
    }
  const clients = pool as Pool
  return {
    query: (text, values) => clients.query(text, values),
    transaction: async (work) => onClient(await clients.connect(), work),
    async listen(channel, notify) {
      let open = true,
        leave = () => {}
      async function connect() {
        const client = await clients.connect()
        let held = true
        const end = (error: unknown = true) => {
          if (!held) return
          held = false
          client.release(error)
          if (open) again()
        }
        client.on?.('error', end)
        client.on?.('end', () => end())
        client.on?.('notification', (message) => notify(message.payload))
        try {
          await client.query('LISTEN ' + quote(channel))
        } catch (error) {
          held = false
          client.release(error)
          throw error
        }
        leave = () => end()
        if (!open) leave()
      }
      function again() {
        setTimeout(() => {
          // Something can have changed in between.
          if (open) connect().then(() => notify(), again)
        }, 1000).unref()
      }
      await connect()
      return () => {
        open = false
        leave()
      }
    },
  }
}

const codeOf = (error: any) => String(error?.code ?? '')
// Someone else holds what this transaction needs. Running it again is safe.
const transient = (error: unknown) => ['40001', '40P01', '55P03'].includes(codeOf(error))
// Whatever else fails while a row is written is about that row, for example a constraint, a value
// that is too long for an index or an error that a trigger raises. These are not: the connection,
// the transaction, a mistake in the SQL, missing resources, a timeout or a defect.
const refusal = (error: unknown) =>
  /^(?!08|25|40|42|53|55|57|58|72|HV|XX|E[A-Z]{4})[0-9A-Z]{5}$|^42501$/.test(codeOf(error))
// The message of a function is for people. The standard and Postgres leave these codes to it.
const raised = (error: any) => error.routine === 'exec_stmt_raise' || /^[6-9I-Z]/.test(codeOf(error))
const reason = (error: any): string =>
  error.constraint ?? error.constraint_name ?? (raised(error) ? error.message : codeOf(error))

export async function createSyncServer<P extends Principal>(options: ServerOptions<P>) {
  const { schema = 'quarkstore', setup = true, tables, pool } = options
  const S = quote(schema)
  const driver = driverOf(pool)
  const sources = new Map(mappings(options).map((m) => [m.table, m]))
  const rule = rulesOf(tables)
  const bounds = limits(options)
  const { quota, retention, fileLimit } = bounds
  const generated = new Map<string, Set<string>>()
  const types = new Map<string, Map<string, string>>()
  // Tables that others refer to come first.
  const order: string[] = []
  let related = false
  await prepare()

  async function prepare() {
    const installed = async () => {
      const { rows } = await driver.query(`SELECT to_regclass('${S}.sources') IS NOT NULL AS found`)
      if (!rows[0].found)
        return new Map<string, { definition: string; arguments: string | null; ready: boolean }>()
      const known = await driver.query(
        `SELECT t, definition, to_json(arguments)::text AS arguments, ready FROM ${S}.sources`,
      )
      return new Map(known.rows.map((r) => [r.t as string, r]))
    }
    // Say what is wrong with a mapping before Postgres does.
    const missing = new Set<string>()
    const places = new Map<string, { id: string; numbers: string }>()
    for (const { from, table, key, fields, column, rows: view, triggers } of sources.values()) {
      const { rows } = await driver.query(
        `SELECT a.attname AS name, a.attgenerated <> '' OR a.attidentity = 'a' AS generated,
          EXISTS (SELECT FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisunique AND i.indisvalid
            AND i.indimmediate AND i.indpred IS NULL AND (
              SELECT bool_or(n = a.attnum) AND bool_and(n = a.attnum OR n IS NOT DISTINCT FROM space.attnum)
              FROM unnest(i.indkey::int2[]) WITH ORDINALITY AS c(n, position) WHERE position <= i.indnkeyatts
            )) AS "unique",
          a.attrelid::text AS id, a.attnum AS number, format_type(a.atttypid, a.atttypmod) AS type,
          row_security_active(a.attrelid) AS hidden,
          (SELECT relkind = 'r' FROM pg_class WHERE oid = a.attrelid)
            AND NOT EXISTS (SELECT FROM pg_inherits WHERE a.attrelid IN (inhrelid, inhparent)) AS ordinary,
          to_regclass($4::text) IS NOT NULL AND (SELECT count(*) = 4 FROM pg_trigger WHERE tgrelid = a.attrelid
            AND tgenabled IN ('O', 'A') AND tgname IN (SELECT json_array_elements_text($2::text::json))) AS connected
        FROM pg_attribute a LEFT JOIN pg_attribute space
          ON space.attrelid = a.attrelid AND space.attname = $3::text AND NOT space.attisdropped
        WHERE a.attrelid = to_regclass($1::text)::oid AND a.attnum > 0 AND NOT a.attisdropped`,
        [from, stringify(triggers), column ?? null, view],
      )
      if (!rows.length) throw Error(`There is no table ${from} for ${table}`)
      // Writes to a partition, or to a table that inherits, can skip the triggers of the other one.
      if (!rows[0].ordinary) throw Error(`${from} is not an ordinary table`)
      const columns = new Map(rows.map((r) => [r.name as string, r]))
      types.set(table, new Map(rows.map((r) => [r.name as string, r.type as string])))
      for (const c of [...Object.values(fields), ...(column ? [column] : [])])
        if (!columns.has(c)) throw Error(`The table ${from} has no column ${c}`)
      const primary = columns.get(fields[key])
      if (!primary.unique || primary.generated)
        throw Error(
          `${from}.${fields[key]} needs a unique index${column ? ` of its own or with ${column}` : ''}` +
            ', and values that a device can choose',
        )
      // Those rows would look deleted.
      if (rows[0].hidden)
        throw Error(`A row-level security policy hides rows of ${from}. Use a role with BYPASSRLS`)
      if (!rows[0].connected) missing.add(table)
      const numbers = [fields[key], column, ...Object.values(fields)].map((c) =>
        c === undefined ? 'NULL' : columns.get(c)!.number,
      )
      places.set(table, { id: rows[0].id, numbers: `{${numbers}}` })
      generated.set(table, new Set(rows.filter((r) => r.generated).map((r) => r.name)))
    }
    const { rows: links } = await driver.query(
      `WITH s AS (SELECT t, to_regclass(f) AS id FROM json_to_recordset($1::text::json) AS r(t text, f text))
      SELECT child.t AS child, parent.t AS parent FROM pg_constraint c
      JOIN s child ON child.id = c.conrelid JOIN s parent ON parent.id = c.confrelid WHERE c.contype = 'f'`,
      [stringify([...sources.values()].map(({ table, from }) => ({ t: table, f: from })))],
    )
    related = links.some(({ child, parent }) => child !== parent)
    const visit = (table: string, path: string[]) => {
      if (order.includes(table) || path.includes(table)) return
      for (const { child, parent } of links) if (child === table) visit(parent, [...path, table])
      order.push(table)
    }
    for (const table of sources.keys()) visit(table, [])
    let state = await installed()
    for (const [t, { definition }] of state) {
      if (!t || sources.has(t)) continue
      if (definition)
        throw Error(
          `The table ${t} is still connected in ${schema}. Add it to tables or run disconnect()`,
        )
      // It would lose what devices write to it when somebody connects it again.
      if (rule(t))
        throw Error(
          `The table ${t} was disconnected. Connect it again or leave it out of tables. To keep its rows ` +
            `as documents, delete it from ${schema}.sources`,
        )
    }
    for (const table of missing) {
      const known = state.get(table)
      const [former] = known?.definition ? JSON.parse(known.definition) : []
      if (former && qualified(former) !== sources.get(table)!.from)
        throw Error(`The table ${table} is still connected to ${former}. Run disconnect() first`)
      // The table was created again or a trigger was disabled, so changes can be missing.
      if (known) known.definition = ''
      else if (state.size) {
        const { rows } = await driver.query(
          `SELECT EXISTS (SELECT FROM ${S}.docs WHERE t = $1 AND v IS NOT NULL) AS found`,
          [table],
        )
        if (rows[0].found)
          throw Error(
            `${table} already has documents. Copy them to ${sources.get(table)!.from} and use another name`,
          )
      }
    }
    // Whether the triggers use these columns. Another one can have the name of a renamed column. In a
    // restored table they go by the names, which is enough where only a migration can change them.
    const placed = (table: string) => {
      const [, id, , , , numbers] = JSON.parse(state.get(table)?.arguments ?? '[]')
      const place = places.get(table)!
      return place.id === id ? place.numbers === numbers : !setup
    }
    const current = () =>
      state.get('')?.definition === versionOf(options) &&
      [...sources.values()].every(
        ({ table, definition }) => state.get(table)?.definition === definition && placed(table),
      )
    if (!current()) {
      if (!setup)
        throw Error('The database is not up to date. Run the SQL of schema() with these options')
      // The other programs queue behind this while it waits for a table, so it waits briefly and
      // gives them time in between.
      for (const group of statements(options))
        await atomic(async (tx) => {
          await tx.query(
            `SELECT ${patience('500ms')}, set_config('client_min_messages', 'warning', true)`,
          )
          await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('${schema}', 0))`)
          for (const statement of group) await tx.query(statement)
        }, 100)
      state = await installed()
    }
    await record()
    let copied = false
    for (const { table, definition } of sources.values())
      if (!state.get(table)!.ready) {
        copied = true
        await refresh(table)
        await driver.query(`UPDATE ${S}.sources SET ready = true WHERE t = $1 AND definition = $2`, [
          table,
          definition,
        ])
      }
    if (copied) await driver.query(`ANALYZE ${S}.docs`)
  }
  // Makes the database remember the values of the fields that decide who reads a row.
  async function record() {
    const { rows } = await driver.query(`SELECT t, to_json(fields)::text AS fields FROM ${S}.rules`)
    const known = new Map(rows.map((r) => [r.t as string, JSON.parse(r.fields) as string[]]))
    const added = Object.keys(tables ?? {}).flatMap((t) => {
      const fields = rule(t)!.read?.filter((f) => !known.get(t)?.includes(f)) ?? []
      return fields.length ? [[t, fields]] : []
    })
    if (!added.length) return
    await atomic(async (tx) => {
      await tx.query(`SELECT ${patience('500ms')}`)
      // Wait for the transactions that do not know these fields.
      await tx.query(`LOCK TABLE ${S}.rules IN ACCESS EXCLUSIVE MODE`)
      await tx.query(
        `INSERT INTO ${S}.rules AS r (t, fields)
        SELECT key, ARRAY(SELECT json_array_elements_text(value)) FROM json_each($1::text::json)
        ON CONFLICT (t) DO UPDATE SET fields = ARRAY(SELECT DISTINCT unnest(r.fields || excluded.fields))`,
        [stringify(Object.fromEntries(added))],
      )
    }, 100)
  }
  // Compares every row of a connected table with what the devices got.
  async function refresh(table: string) {
    const { rows: spaces } = await driver.transaction(async (tx) => {
      await tx.query('SET LOCAL row_security = off')
      return tx.query(
        `SELECT w, bool_or(found) AS found FROM (
          SELECT DISTINCT w, true AS found FROM ${sources.get(table)!.rows}
          UNION ALL SELECT DISTINCT w, false FROM ${S}.docs WHERE t = $1
        ) spaces GROUP BY w`,
        [table],
      )
    })
    for (const { w, found } of spaces)
      await atomic((tx) => tx.query(`SELECT ${S}.refresh($1, $2, $3)`, [table, w, found]))
  }

  type Tx = { query: Query }
  const lock = (tx: Tx, w: string) =>
    tx.query(`SELECT ${patience('3s')}, ${lockOf('$1', slot('$2'))}`, [schema, w])
  async function atomic<T>(work: (tx: Tx) => Promise<T>, pause = 20): Promise<T> {
    for (let attempt = 1; ; attempt++)
      try {
        return await driver.transaction(work)
      } catch (error) {
        // Another program can hold a row or a table for some seconds.
        if (!transient(error) || attempt >= (codeOf(error) === '55P03' ? 20 : 8)) throw error
        await new Promise((resolve) => setTimeout(resolve, attempt * pause * (0.5 + Math.random())))
      }
  }
  const head = `coalesce((SELECT max(rev) FROM ${S}.docs WHERE w = $1), 0)`
  const history = `(SELECT id FROM ${S}.histories ORDER BY n DESC LIMIT 1)`
  const document = (row: any): Remote => ({
    table: row.t,
    key: JSON.parse(row.k),
    value: row.v === null ? null : JSON.parse(row.v),
    revision: Number(row.rev),
  })

  type Accepted = {
    op: Operation
    k: string
    current?: Remote
    former?: Former
    // How much of the storage those take.
    bytes?: number
  }
  type Outcome = { value: Document; revision: number } | { refused: string; again?: boolean }
  // New rows can refer to each other and moved rows to new ones, so deletions come last.
  const rank = ({ op, current }: Accepted) =>
    op.value
      ? order.indexOf(op.table) * 2 + (current?.value ? 1 : 0)
      : order.length * 3 - order.indexOf(op.table)
  // The columns that a write sets. A new row leaves the others to the defaults of the table. In an
  // existing one they stay as they are, even where a number has more digits than JavaScript keeps.
  function columnsOf({ op, current }: Accepted) {
    const { fields, key, column, table } = sources.get(op.table)!
    const before = current?.value
    return Object.entries(fields).filter(
      ([f, c]) =>
        op.value &&
        c !== fields[key] &&
        c !== column &&
        !generated.get(table)!.has(c) &&
        (before
          ? stringify(op.value[f] ?? null) !== stringify(before[f] ?? null)
          : op.value[f] !== undefined),
    )
  }
  // Reads the columns of a table from the JSON in the first parameter.
  const input = (table: string, columns: string[]) =>
    `json_to_recordset($1::text::json) AS r(${columns.map((c) => `${quote(c)} ${types.get(table)!.get(c)}`).join(', ')})`
  // Writes rows of a connected table and returns the keys of those that it changed. The trigger
  // of the table records them with their revisions.
  async function write(tx: Tx, w: string, rows: Accepted[], columns: [string, string][]) {
    const [{ op, current }] = rows
    const { from, fields, key, column, table } = sources.get(op.table)!
    if (op.value && current?.value && !columns.length) return rows.map((r) => r.k)
    const records = rows.map(({ op }) => ({
      ...Object.fromEntries(columns.map(([f, c]) => [c, op.value![f]])),
      [fields[key]]: op.key,
      ...(column && { [column]: w }),
    }))
    const ids = [...new Set([fields[key], column ?? fields[key]])]
    const set = columns.map(([, c]) => c)
    const all = [...ids, ...set].map(quote)
    const given = input(table, [...ids, ...set])
    const same = ids.map((c) => `s.${quote(c)} = r.${quote(c)}`).join(' AND ')
    const sql = !op.value
      ? `DELETE FROM ${from} s USING ${given} WHERE ${same}`
      : current?.value
        ? `UPDATE ${from} s SET ${set.map((c) => `${quote(c)} = r.${quote(c)}`).join(', ')} FROM ${given} WHERE ${same}`
        : `INSERT INTO ${from} AS s (${all.join(', ')}) SELECT ${all.map((c) => 'r.' + c).join(', ')} FROM ${given}`
    const written = await tx.query(`${sql} RETURNING to_jsonb(s.${quote(ids[0])})::text AS k`, [
      stringify(records),
    ])
    return written.rows.map((r) => r.k as string)
  }
  async function writeAll(tx: Tx, w: string, rows: Accepted[], since: number) {
    const outcomes = new Map<Operation, Outcome>()
    let immediate = false
    // Writes all of these rows or none of them.
    async function attempt(part: Accepted[]) {
      await tx.query('SAVEPOINT quark')
      try {
        if (immediate) await tx.query('SET CONSTRAINTS ALL DEFERRED')
        const groups = new Map<string, { rows: Accepted[]; columns: [string, string][] }>()
        for (const row of part) {
          const columns = columnsOf(row),
            id = stringify([rank(row), columns])
          const group = groups.get(id)
          if (group) group.rows.push(row)
          else groups.set(id, { rows: [row], columns })
        }
        const written = new Set<string>()
        for (const { rows, columns } of groups.values())
          for (const k of await write(tx, w, rows, columns))
            written.add(stringify([rows[0].op.table, k]))
        await tx.query('SET CONSTRAINTS ALL IMMEDIATE')
        // An edit that leaves the row as it was still gets a revision of its own.
        const stored = await tx.query(
          `WITH o AS (SELECT * FROM json_to_recordset($2::text::json) AS r(t text, k text)),
          moved AS (UPDATE ${S}.docs d SET rev = nextval('${S}.revisions') FROM o
            WHERE d.w = $1 AND d.t = o.t AND d.k = o.k AND d.rev <= $3::bigint RETURNING d.t, d.k, d.rev)
          SELECT d.t, d.k, d.v::text AS v, coalesce(m.rev, d.rev) AS rev FROM o
          JOIN ${S}.docs d ON d.w = $1 AND d.t = o.t AND d.k = o.k LEFT JOIN moved m ON m.t = d.t AND m.k = d.k`,
          [w, stringify(part.map(({ op, k }) => ({ t: op.table, k }))), since],
        )
        const found = new Map(stored.rows.map((r) => [stringify([r.t, r.k]), document(r)]))
        const results = part.map(({ op, k }) => {
          const id = stringify([op.table, k]),
            row = found.get(id)
          // A trigger of the table skipped the write, or the database changed the key.
          if (!row || !written.has(id))
            throw Object.assign(Error(), { code: '22000', constraint: 'ignored' })
          return [op, row] as const
        })
        await tx.query('RELEASE SAVEPOINT quark')
        immediate = true
        for (const [op, row] of results) outcomes.set(op, row)
      } catch (error) {
        if (!refusal(error)) throw error
        await tx.query('ROLLBACK TO SAVEPOINT quark')
        return error
      }
    }
    // Halves a group until every row that the database refuses is alone.
    async function settle(part: Accepted[], next: Accepted[], error?: unknown) {
      error ??= await attempt(part)
      if (!error) return
      if (part.length > 1) {
        const half = part.length >> 1
        await settle(part.slice(0, half), next)
        return settle(part.slice(half), next)
      }
      // Another edit can still add, rename or delete the row that is in the way.
      const again = raised(error) || ['23503', '23505', '23P01'].includes(codeOf(error))
      outcomes.set(part[0].op, { refused: reason(error), ...(again && { again }) })
      if (again) next.push(part[0])
    }
    const sorted = [...rows].sort((a, b) => rank(a) - rank(b))
    let error = await attempt(sorted)
    if (!error) return outcomes
    // Deleting a row can also delete the ones that refer to it. Settle everything else first, and
    // then the deletions of one table at a time.
    const stage = (row: Accepted) => Math.max(rank(row), order.length * 2)
    let queue: Accepted[] = []
    for (const current of new Set(sorted.map(stage))) {
      queue.push(...sorted.filter((row) => stage(row) === current))
      for (let left = Infinity; queue.length && queue.length < left;) {
        left = queue.length
        const next: Accepted[] = []
        await settle(queue, next, left === sorted.length ? error : undefined)
        error = undefined
        queue = next
      }
    }
    return outcomes
  }
  // Wait for the rows that another transaction is changing before taking the workspace, which that
  // transaction needs in order to commit.
  async function claim(tx: Tx, w: string, operations: Operation[]) {
    const mapped = operations.filter((op) => sources.has(op.table))
    if (!mapped.length) return
    // Pushes to one workspace take turns.
    await tx.query(`SELECT ${patience('3s')}, pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      schema + ':' + w,
    ])
    // Two programs that lock the same rows in another order wait for each other. After a second
    // Postgres ends one of them, so this one lets go of its rows long before that.
    await tx.query(`SELECT ${patience('250ms')}`)
    for (const table of order) {
      const { from, fields, key } = sources.get(table)!
      const own = mapped.filter((op) => op.table === table)
      if (!own.length) continue
      const id = quote(fields[key])
      await tx.query('SAVEPOINT quark')
      try {
        await tx.query(
          `SELECT FROM ${from} s WHERE s.${id} IN (
            SELECT r.${id} FROM ${input(table, [fields[key]])}
          ) ORDER BY s.${id} FOR ${own.every((op) => op.value) ? 'NO KEY ' : ''}UPDATE`,
          [stringify(own.map((op) => ({ [fields[key]]: op.key })))],
        )
        await tx.query('RELEASE SAVEPOINT quark')
      } catch (error) {
        // A key of another type. The write below refuses that row alone.
        if (!refusal(error)) throw error
        await tx.query('ROLLBACK TO SAVEPOINT quark')
      }
    }
  }
  async function reclaim(tx: Tx, w: string, before: number, live: number, receipts: number) {
    if (live + receipts <= quota) return
    live -= (await collect(tx, w)).bytes
    // A workspace can start over a lowered quota. Still accept what does not add to it.
    check(live <= Math.max(quota, before), 507, full)
    const excess = live + receipts - quota
    if (excess > 0)
      await discard(
        tx,
        w,
        `(id, u) IN (SELECT id, u FROM (
          SELECT id, u, sum(length(id) + 64) OVER (ORDER BY created, u, id) - length(id) - 64 AS before
          FROM ${S}.receipts WHERE w = $1
        ) oldest WHERE before < $2::bigint)`,
        excess,
      )
  }
  const discard = (tx: Tx, w: string, condition: string, value: unknown) =>
    tx.query(
      `WITH gone AS (DELETE FROM ${S}.receipts WHERE w = $1 AND ${condition} RETURNING rev, length(id) + 64 AS bytes)
      UPDATE ${S}.spaces SET receipts = receipts - bytes, discarded = greatest(discarded, rev)
      FROM (SELECT sum(bytes) AS bytes, max(rev) AS rev FROM gone) total WHERE w = $1 AND rev IS NOT NULL`,
      [w, value],
    )
  // Files that no current row mentions and that nobody touched for a day.
  async function collect(tx: Tx, w: string) {
    const { rows } = await tx.query(
      `WITH gone AS (
        DELETE FROM ${S}.files WHERE w = $1 AND modified < now() - $2::bigint * interval '1 ms' AND h NOT IN (
          SELECT m[1] FROM ${S}.docs, regexp_matches(v::text, '"\\$attachment" ?: ?"([0-9a-f]{64})"', 'g') m
          WHERE w = $1 AND v::text LIKE '%"$attachment"%'
        ) RETURNING h, size
      ), chunks AS (DELETE FROM ${S}.chunks c USING gone WHERE c.w = $1 AND c.h = gone.h),
      total AS (SELECT count(*) AS removed, coalesce(sum(size), 0) AS bytes FROM gone),
      space AS (UPDATE ${S}.spaces SET live = live - bytes FROM total WHERE w = $1)
      SELECT removed, bytes FROM total`,
      [w, day],
    )
    return { removed: Number(rows[0].removed), bytes: Number(rows[0].bytes) }
  }
  const usage = async (tx: Tx, w: string) => {
    const { rows } = await tx.query(`SELECT live, receipts FROM ${S}.spaces WHERE w = $1`, [w])
    return { live: Number(rows[0]?.live ?? 0), receipts: Number(rows[0]?.receipts ?? 0) }
  }
  const compact = (w: string) =>
    atomic(async (tx) => {
      await lock(tx, w)
      await discard(tx, w, `created <= now() - $2::bigint * interval '1 ms'`, retention)
      const { rows } = await tx.query(`SELECT ${head} AS head`, [w])
      return Number(rows[0].head)
    })
  const cleanup = (w: string) =>
    atomic(async (tx) => {
      await lock(tx, w)
      return (await collect(tx, w)).removed
    })

  const dirty = new Set<string>()
  let stop: (() => unknown) | undefined,
    poll: ReturnType<typeof setInterval> | undefined,
    started = false,
    closed = false
  // Tells the connected clients about changes from other processes and other programs.
  async function look(spaces: Iterable<string>) {
    const watched = service.watched()
    const list = [...spaces].filter((w) => watched.has(w))
    if (!list.length) return
    const { rows } = await driver.query(
      `SELECT s.w, (SELECT max(rev) FROM ${S}.docs d WHERE d.w = s.w) AS rev
      FROM json_array_elements_text($1::text::json) AS s(w)`,
      [stringify(list)],
    )
    for (const { w, rev } of rows) service.announce(w, Number(rev ?? 0))
  }
  const quietly = (work: Promise<unknown>) => void work.catch(() => {})
  const lookAround = () => quietly(look(service.watched()))
  function changed(w?: string) {
    if (w === undefined) return lookAround()
    // One transaction can change many rows and announce each of them.
    if (!dirty.size)
      setTimeout(() => {
        const spaces = [...dirty]
        dirty.clear()
        quietly(look(spaces))
      }, 5)
    dirty.add(w)
  }
  function watch() {
    if (started) return
    started = true
    const wait = () => {
      if (closed) return
      poll = setInterval(lookAround, 2000)
      poll.unref()
    }
    if (!driver.listen || options.listen === false) return wait()
    driver.listen(schema, changed).then((end) => {
      if (closed) return void end()
      stop = end
      lookAround()
    }, wait)
  }

  const service = createService<P>(options, {
    health: async () => (await driver.query('SELECT 1 AS ok')).rows[0].ok,
    async session(w) {
      const { rows } = await driver.query(
        `SELECT ${head} AS revision, (SELECT json_agg(json_build_object('id', h.id, 'revision', coalesce(r.rev, 0)) ORDER BY h.n)
          FROM ${S}.histories h LEFT JOIN ${S}.restores r ON r.n = h.n AND r.w = $1)::text AS histories`,
        [w],
      )
      return {
        revision: Number(rows[0].revision),
        histories: JSON.parse(rows[0].histories),
        deleteLast: related || undefined,
      }
    },
    async head(w) {
      watch()
      return Number((await driver.query(`SELECT ${head} AS head`, [w])).rows[0].head)
    },
    async pull(w, user, request) {
      const page = collector(user, rule, request, bounds)
      const { changes } = page
      for (let size = page.count; ; size = 1000) {
        const { rows } = await driver.query(
          `SELECT now.head, now.history, p.* FROM (SELECT ${head} AS head, ${history} AS history) now
          LEFT JOIN LATERAL (
            SELECT t, k, v::text AS v, former::text AS former, rev,
              coalesce(sum(octet_length(v::text)) OVER (ORDER BY rev ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS before
            FROM (SELECT * FROM ${S}.docs WHERE w = $1 AND rev > $2::bigint ORDER BY rev LIMIT $3::int) next
          ) p ON p.before < $4::bigint ORDER BY p.rev`,
          [w, page.cursor, size, bounds.pageBytes],
        )
        const last = Number(rows[0].head)
        check(request.history === undefined || request.history === rows[0].history, 412)
        for (const row of rows[0].rev === null ? [] : rows)
          if (!page.add(document(row), () => row.former && JSON.parse(row.former)))
            return { changes, cursor: page.cursor, more: last > page.cursor }
        if (page.cursor >= last) return { changes, cursor: page.cursor, more: false }
      }
    },
    push(w, user, operations, known) {
      check([w, user.id, ...operations.flatMap((op) => [op.id, op.table])].every(plain))
      check(
        operations.every((op) => Buffer.byteLength(stringify(op.key)) <= longest),
        413,
        longKey,
      )
      return atomic(async (tx) => {
        await claim(tx, w, operations)
        await lock(tx, w)
        const { rows } = await tx.query(
          `SELECT ${head} AS head, ${history} AS history, s.live, s.receipts, s.discarded,
            (SELECT json_object_agg(t, fields) FROM ${S}.rules)::text AS rules, ${patience('250ms')}
          FROM (SELECT) one LEFT JOIN ${S}.spaces s ON s.w = $1`,
          [w],
        )
        const [state] = rows
        check(known === undefined || known === state.history, 412)
        const previous = Number(state.head)
        const recorded: Record<string, string[]> = JSON.parse(state.rules ?? '{}')
        const results: Result[] = []
        const answered: number[] = []
        let revision: number | undefined,
          since = previous,
          live = 0,
          receipts = 0
        while (results.length < operations.length) {
          // A repeated row has to see its earlier write.
          const seen = new Set<string>()
          const round: { op: Operation; k: string }[] = []
          for (const op of operations.slice(results.length)) {
            const k = stringify(op.key),
              id = stringify([op.table, k])
            if (seen.has(id)) break
            seen.add(id)
            round.push({ op, k })
          }
          // One lookup for each row, also before the first statistics of a new table.
          const stored = await tx.query(
            `SELECT r.digest, r.rev AS receipt, d.t, d.k, d.v::text AS v, d.former::text AS former, d.rev
            FROM json_to_recordset($2::text::json) AS o(i int, id text, t text, k text)
            LEFT JOIN LATERAL (SELECT * FROM ${S}.receipts WHERE w = $1 AND u = $3 AND id = o.id LIMIT 1) r ON true
            LEFT JOIN LATERAL (SELECT * FROM ${S}.docs WHERE w = $1 AND t = o.t AND k = o.k LIMIT 1) d ON true
            ORDER BY o.i`,
            [w, stringify(round.map(({ op, k }, i) => ({ i, id: op.id, t: op.table, k }))), user.id],
          )
          const answers = new Map<Operation, Result>()
          const accepted: Accepted[] = []
          for (const [i, { op, k }] of round.entries()) {
            const row = stored.rows[i]
            const current = row.rev === null ? undefined : document(row)
            const answer = judge(
              op,
              user,
              rule(op.table),
              row.digest === null
                ? undefined
                : {
                    same: () => fingerprint(op).toString('hex') === row.digest,
                    revision: Number(row.receipt),
                  },
              current,
              state.discarded === null ? undefined : Number(state.discarded),
            )
            if (!answer) {
              const source = sources.get(op.table)
              for (const [f, v] of Object.entries((source && op.value) || {}))
                check(
                  v === null || Object.hasOwn(source!.fields, f),
                  409,
                  `${op.table} has no column for ${f}`,
                )
              const former = row.former ?? ''
              accepted.push({
                op,
                k,
                current,
                former: JSON.parse(former || '{}'),
                bytes: Buffer.byteLength(former),
              })
              continue
            }
            // The database can have stored more than the device sent, or have moved the row away.
            if (!answer.conflict && current?.revision === answer.remote.revision) {
              const shown = visible(current.value, rule(op.table)?.read, user.read)
              answer.remote = { ...current, value: shown ? current.value : null }
            }
            answers.set(op, answer)
          }
          const files = new Set<string>()
          for (const { op } of accepted) references(op.value, files)
          if (files.size) {
            const found = await tx.query(
              `SELECT count(*) AS n FROM ${S}.files WHERE w = $1 AND complete
              AND h IN (SELECT json_array_elements_text($2::text::json))`,
              [w, stringify([...files])],
            )
            check(Number(found.rows[0].n) === files.size, 409, 'Upload the attachments of a row first')
          }
          const mapped = accepted.filter(
            ({ op, current }) => sources.has(op.table) && (op.value || current?.value),
          )
          const outcomes = mapped.length
            ? await writeAll(tx, w, mapped, since)
            : new Map<Operation, Outcome>()
          const saved: { op: Operation; value: Document; row: object }[] = []
          for (const { op, k, current, former, bytes } of accepted) {
            const { id, table, key, value } = op
            const outcome = outcomes.get(op)
            if (outcome && 'refused' in outcome) {
              const { value = null, revision = 0 } = current ?? {}
              const remote = { table, key, value, revision }
              answers.set(op, { id, conflict: true, ...outcome, remote })
              continue
            }
            const { read } = rule(table)!
            const row = { i: saved.length, t: table, k, id, digest: fingerprint(op).toString('hex') }
            receipts += id.length + 64
            if (outcome) {
              const { revision: rev, value } = outcome
              const shown = visible(value, read, user.read) ? value : null
              saved.push({ op, value: shown, row: { ...row, rev } })
              continue
            }
            const v = value && stringify(value)
            const known = recorded[table]
            const changed = known && current?.value ? formerly(former!, current.value, known) : former!
            const past = Object.keys(changed).length ? stringify(changed) : ''
            saved.push({ op, value, row: { ...row, v, former: past || null } })
            // Rows of a connected table are not part of the storage of a workspace.
            if (!sources.has(table))
              live +=
                Buffer.byteLength(v ?? 'null') +
                Buffer.byteLength(past) -
                bytes! +
                (current ? -Buffer.byteLength(stringify(current.value)) : table.length + k.length + 32)
          }
          if (saved.length) {
            const { rows: assigned } = await tx.query(
              `WITH o AS MATERIALIZED (
                SELECT i, t, k, v, former, id, digest, rev IS NULL AS doc, coalesce(rev, nextval('${S}.revisions')) AS rev
                FROM (SELECT * FROM json_to_recordset($3::text::json) AS r(i int, t text, k text, v text, former text,
                  id text, digest text, rev bigint) ORDER BY i) each
              ), docs AS (
                INSERT INTO ${S}.docs(w, t, k, v, former, rev)
                SELECT $1, t, k, v::json, former::json, rev FROM o WHERE doc
                ON CONFLICT (w, t, k) DO UPDATE SET v = excluded.v, former = excluded.former, rev = excluded.rev
              ), receipts AS (
                INSERT INTO ${S}.receipts(w, u, id, digest, rev) SELECT $1, $2, id, digest, rev FROM o
              )
              SELECT rev FROM o ORDER BY i`,
              [w, user.id, stringify(saved.map((r) => r.row))],
            )
            for (const [i, { op, value }] of saved.entries()) {
              const { id, table, key } = op
              const rev = Number(assigned[i].rev)
              revision = Math.max(revision ?? 0, rev)
              answered.push(rev)
              answers.set(op, { id, remote: { table, key, value, revision: rev } })
            }
            since = Math.max(since, revision ?? 0)
          }
          for (const { op } of round) results.push(answers.get(op)!)
        }
        if (revision) {
          await tx.query(
            `INSERT INTO ${S}.spaces AS s (w, live, receipts) VALUES ($1, $2::bigint, $3::bigint)
            ON CONFLICT (w) DO UPDATE SET live = s.live + excluded.live, receipts = s.receipts + excluded.receipts
            ${options.listen === false ? '' : `RETURNING pg_notify('${schema}', $1)`}`,
            [w, live, receipts],
          )
          const before = Number(state.live ?? 0)
          await reclaim(tx, w, before, before + live, Number(state.receipts ?? 0) + receipts)
        }
        if (!revision || !operations.some((op) => sources.has(op.table)))
          return { results, previous, revision }
        // The database can change more rows, for example with a cascade. The device has to pull them.
        const { rows: all } = await tx.query(
          `SELECT max(rev) AS last, count(*) FILTER (WHERE rev NOT IN (
            SELECT value::bigint FROM json_array_elements_text($3::text::json))) AS others
          FROM ${S}.docs WHERE w = $1 AND rev > $2::bigint`,
          [w, previous, stringify(answered)],
        )
        const last = Number(all[0].last)
        return { results, previous: Number(all[0].others) ? last : previous, revision: last }
      })
    },
    async file(w, action, body) {
      const { hash: h, offset } = body
      check(typeof h === 'string' && /^[0-9a-f]{64}$/.test(h) && plain(w))
      const find = async (tx: Tx) => {
        const { rows } = await tx.query(
          `SELECT size, complete FROM ${S}.files WHERE w = $1 AND h = $2`,
          [w, h],
        )
        return { offset: Number(rows[0]?.size ?? 0), complete: !!rows[0]?.complete }
      }
      if (action === 'stat') return find(driver)
      if (action === 'download') {
        const { offset: size, complete } = await find(driver)
        check(complete, 404)
        check(Number.isSafeInteger(offset) && offset >= 0 && offset <= size)
        const { rows } = await driver.query(
          `SELECT start, encode(data, 'base64') AS data FROM ${S}.chunks
          WHERE w = $1 AND h = $2 AND start > $3::bigint - ${chunkSize} AND start < $3::bigint + ${chunkSize} ORDER BY start`,
          [w, h, offset],
        )
        const first = Number(rows[0]?.start ?? 0)
        const bytes = Buffer.concat(rows.map((r) => Buffer.from(r.data, 'base64')))
        const data = bytes.subarray(offset - first, offset - first + chunkSize)
        check(data.length === Math.min(chunkSize, size - offset), 500)
        return { data: data.toString('base64'), size }
      }
      check(typeof body.data === 'string' && body.data.length <= 87384)
      return atomic(async (tx) => {
        await lock(tx, w)
        const known = await find(tx)
        if (known.complete || offset !== known.offset) return known
        const chunk = Buffer.from(body.data, 'base64'),
          size = offset + chunk.length
        check(size <= fileLimit, 413)
        check(chunk.length || body.end)
        if (chunk.length)
          await tx.query(
            `INSERT INTO ${S}.chunks VALUES ($1, $2, $3::bigint, decode($4::text, 'base64'))`,
            [w, h, offset, chunk.toString('base64')],
          )
        if (body.end) {
          const { rows } = await tx.query(
            `SELECT encode(sha256(coalesce(string_agg(data, ''::bytea ORDER BY start), '')), 'hex') AS digest
            FROM ${S}.chunks WHERE w = $1 AND h = $2`,
            [w, h],
          )
          if (rows[0].digest !== h) {
            await tx.query(`DELETE FROM ${S}.chunks WHERE w = $1 AND h = $2`, [w, h])
            await tx.query(`DELETE FROM ${S}.files WHERE w = $1 AND h = $2`, [w, h])
            await tx.query(`UPDATE ${S}.spaces SET live = live - $2::bigint WHERE w = $1`, [w, offset])
            return { corrupt: true }
          }
        }
        const before = await usage(tx, w)
        await tx.query(
          `INSERT INTO ${S}.files VALUES ($1, $2, $3::bigint, $4::boolean)
          ON CONFLICT (w, h) DO UPDATE SET size = excluded.size, complete = excluded.complete, modified = now()`,
          [w, h, size, !!body.end],
        )
        await tx.query(
          `INSERT INTO ${S}.spaces AS s (w, live) VALUES ($1, $2::bigint)
          ON CONFLICT (w) DO UPDATE SET live = s.live + excluded.live`,
          [w, chunk.length],
        )
        await reclaim(tx, w, before.live, before.live + chunk.length, before.receipts)
        return { offset: size, complete: !!body.end }
      })
    },
    compact,
    cleanup,
    async bytes(w) {
      const { live, receipts } = await usage(driver, w)
      return live + receipts
    },
  })
  const { announce: _, watched: __, close, ...rest } = service
  return {
    ...rest,
    compact,
    cleanup,
    refresh,
    async close() {
      closed = true
      clearInterval(poll)
      await close()
      await stop?.()
    },
  }
}
