import {
  BTreeIndex,
  withCollectionConfigFactory,
  type BaseCollectionConfig,
  type CollectionConfig,
  type InferSchemaOutput,
  type PendingMutation,
  type StandardSchema,
  type UtilsRecord,
} from '@tanstack/db'
import type { Database, Field, Store } from '@quarkstore/db'
import { follow, type Key } from './loader.js'
import type { Nullable, Row, Table } from './request.js'

type Changes = { mutations: ReadonlyArray<PendingMutation<any>> }
export interface QuarkStoreCollectionUtils extends UtilsRecord {
  /** Saves what a manual transaction changed in this table. Call it in the `mutationFn`. */
  acceptMutations: (transaction: Changes) => Promise<void>
}

type Missing<T, K extends keyof T> = {
  [P in K]: undefined extends T[P] ? P : null extends T[P] ? P : never
}[K]
type KeyOf<T, P extends keyof T> = Extract<T[P], Key>
type Schema = StandardSchema<any>
export type QuarkStoreCollectionConfig<
  T extends object,
  P extends Field<T>,
  F extends Field<T>,
  M extends string = never,
  S extends Schema = never,
> = Omit<
  BaseCollectionConfig<T, KeyOf<T, P>, S, QuarkStoreCollectionUtils>,
  'getKey' | 'syncMode' | 'utils'
> & {
  /** A table of a QuarkStore database, such as `db.tasks`. Its primary key is the collection key. */
  table: Store<T, P, F, any, M> &
    ([NonNullable<T[P]>] extends [Key] ? unknown : 'The primary key must be a string or a number')
} & ([Missing<T, Exclude<F, M | P>>] extends [never]
    ? { nullable?: Record<never, boolean> }
    : {
        /**
         * Says for each indexed field that can be empty whether some rows have no value there. An
         * index leaves such rows out. With `true` they are looked up in the whole table when a
         * query needs them. With `false` they are missing from the results that an index provides.
         */
        nullable: { [K in Missing<T, Exclude<F, M | P>>]: boolean }
      })
type Options<T extends object, P extends keyof T, S extends Schema> = CollectionConfig<
  T,
  KeyOf<T, P>,
  S,
  QuarkStoreCollectionUtils
> & { utils: QuarkStoreCollectionUtils }

const tables = new WeakMap<object, Table>()
// TanStack DB adds these fields to each row that it returns. A copy of such a row still has them.
const added = new Set(['$hasPendingWrites', '$origin', '$key', '$collectionId'])
const own = (row: Row): Row =>
  Object.fromEntries(Object.entries(row).filter(([field]) => !added.has(field)))
/**
 * Saves what a manual transaction changed in the tables of one database, all of it or nothing.
 * Changes of other collections are left to you.
 */
export async function acceptMutations({ mutations }: Changes): Promise<void> {
  let db: Database | undefined
  const names = new Set<string>(),
    work: [string, PendingMutation<any>][] = []
  for (const mutation of mutations) {
    const table = tables.get(mutation.collection.utils)
    if (!table) continue
    if (db && db !== table.db)
      throw Error('One transaction cannot save to both ' + db.name + ' and ' + table.db.name)
    db = table.db
    names.add(table.name)
    work.push([table.name, mutation])
  }
  if (!db) return
  await db.transaction([...names], async (tx) => {
    const updates: [string, PromiseLike<unknown>][] = []
    for (const [name, { type, key, changes, modified }] of work) {
      const table = tx[name] as unknown as Table
      // The collection does not know the rows that it has not loaded. Never replace one of them.
      if (type === 'insert') void table.add(own(modified))
      else if (type === 'delete') void table.delete(key)
      // Another tab can have changed the other fields.
      else
        updates.push([name + ' ' + key, table.update(key, (row: Row) => ({ ...row, ...own(changes) }))])
    }
    for (const [row, update] of updates)
      if ((await update) === undefined) throw Error(row + ' no longer exists')
  })
}

/**
 * Options for a collection that reads only the rows that its live queries need, through the indexes
 * of a QuarkStore table. Changes of the table appear in the queries, also those of other tabs.
 *
 * @example
 * const tasks = createCollection(quarkStoreCollectionOptions({ table: db.tasks }))
 */
export function quarkStoreCollectionOptions<
  T extends object,
  P extends Field<T>,
  F extends Field<T>,
  S extends Schema,
  M extends string = never,
>(
  config: QuarkStoreCollectionConfig<T, P, F, M, S> & {
    schema: S & (InferSchemaOutput<S> extends T ? unknown : never)
  },
): Options<T, P, S> & { schema: S }
export function quarkStoreCollectionOptions<
  T extends object,
  P extends Field<T>,
  F extends Field<T>,
  M extends string = never,
>(
  config: QuarkStoreCollectionConfig<T, P, F, M> & { schema?: never },
): Options<T, P, never> & { schema?: never }
export function quarkStoreCollectionOptions(config: any): any {
  const {
    table,
    nullable = {},
    onInsert,
    onUpdate,
    onDelete,
    ...rest
  }: Omit<BaseCollectionConfig<Row, Key, any, any>, 'getKey'> & {
    table: Table
    nullable?: Nullable
  } = config
  const utils: QuarkStoreCollectionUtils = {
    acceptMutations: ({ mutations }) =>
      acceptMutations({ mutations: mutations.filter(({ collection }) => collection.utils === utils) }),
  }
  tables.set(utils, table)
  const loose = new Set<Key>()
  // The handlers of an app start at once. Their changes are saved in the order of their calls.
  let turn: Promise<unknown> = Promise.resolve()
  const save =
    <A extends { transaction: Changes }>(handler?: (params: A) => unknown) =>
    async (params: A) => {
      const decision = new Promise((done) => done(handler?.(params)))
      // In a list, so that the next turn starts before this change has committed.
      const issued = turn.then(() => decision).then(() => [acceptMutations(params.transaction)])
      turn = issued.catch(() => {})
      // A refusal does not wait for the changes before it.
      await decision
      const [saved] = await issued
      await saved
    }
  const options: CollectionConfig<Row, Key, any, any> = {
    autoIndex: 'eager',
    defaultIndexType: BTreeIndex,
    // The order of text in an index. Another one has to read all rows that match.
    defaultStringCollation: { stringSort: 'lexical' },
    ...rest,
    syncMode: 'on-demand',
    getKey: (row) => row[table.definition.key],
    sync: {
      rowUpdateMode: 'full',
      sync: (params) => follow(table, nullable, loose, params),
    },
    onInsert: save(onInsert),
    onUpdate: save(onUpdate),
    onDelete: save(onDelete),
    utils,
  }
  return withCollectionConfigFactory(options, () => quarkStoreCollectionOptions(config))
}
