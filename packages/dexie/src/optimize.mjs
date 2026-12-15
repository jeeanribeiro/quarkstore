// Build-time changes against the digest-checked Dexie 4.4.7 TypeScript sources.
// Keep the unmodified algorithms for every case outside these narrow paths.
function patch(text, before, after) {
  if (text.split(before).length !== 2) throw Error('Dexie source drift at ' + before)
  return text.replace(before, () => after)
}
export function optimize(name, code) {
  if (name === 'globals/connections.ts') {
    // A smaller per-instance limit or delayed finalizers can leave several
    // entries above the limit. Discard dead references before evicting live
    // connections in insertion order. As in Dexie, eviction only untracks.
    const begin = code.indexOf('      if (_refs.size > db._options.maxConnections)')
    const end = code.indexOf('\n    };', begin)
    if (begin < 0 || end < 0) throw Error('Dexie connection manager changed')
    code =
      code.slice(0, begin) +
      `      const limit = db._options.maxConnections;
      if (_refs.size > limit) {
        for (const item of _refs) {
          if (!item.deref()) {
            _refs.delete(item);
            _registry.unregister(item);
          }
        }
        for (const item of _refs) {
          if (_refs.size <= limit) break;
          _refs.delete(item);
          _registry.unregister(item);
        }
      }` +
      code.slice(end)
    code = patch(
      code,
      'connections.push(db._novip);',
      `
      connections.push(db._novip);
      const extra = connections.length - db._options.maxConnections;
      if (extra > 0) connections.splice(0, extra);
    `,
    )
  }
  if (name === 'classes/dexie/dexie.ts') {
    // Preserve custom middleware interception of cursor operations.
    code = patch(
      code,
      'this.use(hooksMiddleware);',
      'this.use(hooksMiddleware); this._options._qsPlain = !addons.length;',
    )
    code = patch(code, 'const middlewares =', 'this._options._qsPlain = false; const middlewares =')
    code = patch(
      code,
      'if (stack && this._middlewares[stack]) {',
      'this._options._qsPlain = false; if (stack && this._middlewares[stack]) {',
    )
  }
  if (name === 'classes/where-clause/where-clause.ts') {
    const end = '    return c;\n  }'
    const at = code.indexOf(end, code.indexOf('  anyOf() {'))
    if (at < 0) throw Error('Missing anyOf body')
    code =
      code.slice(0, at) +
      `
    if (c._ctx.isPrimKey && set.length >= 2 && set.length <= 4096 &&
        set.every(k => typeof k === 'string' || (typeof k === 'number' && !Number.isNaN(k)))) {
      c._ctx.algorithm._qsKeys = set.slice();
    }
` +
      code.slice(at)
  }
  if (name === 'classes/collection/collection.ts') {
    code = "import {PSD} from '../../helpers/promise';\n" + code
    // A singleton lookup on an inline key can never store undefined. Reuse
    // getMany's immutable result and keep Dexie's update, hook, observation
    // and error paths. Exclude explicit transactions with shared caches.
    code = patch(
      code,
      'return this.clone()\n        .primaryKeys()\n        .then((keys) => {',
      `
      const key = ctx.range.lower;
      const single = !isUnconditionalDelete && !outbound && !PSD.trans.explicit &&
        !PSD.subscr && ctx.isPrimKey && ctx.range.type === DBCoreRangeType.Equal &&
        (typeof key === 'string' || (typeof key === 'number' && !Number.isNaN(key))) &&
        isPlainKeyRange(ctx) && ctx.limit === Infinity && !ctx.valueMapper &&
        ctx.table.db._options._qsPlain && typeof changes === 'object';
      const lookup = single && coreTable.getMany({trans, keys:[key], cache:'immutable'});
      return (single ? lookup.then(rows => rows[0] === undefined ? [] : [key]) :
        this.clone().primaryKeys()).then((keys) => {`,
    )
    code = patch(code, ': coreTable.getMany({', ': lookup || coreTable.getMany({')
    const marker = '// Special optimization using IDBObjectStore.getAll()'
    const at = code.lastIndexOf('if (isPlainKeyRange', code.indexOf(marker))
    if (at < 0) throw Error('Missing toArray path')
    // The public anyOf cursor still handles secondary indexes, compound keys,
    // filters, user mappers and explicit read/write transactions. Only inline
    // primary keys rule out stored undefined values.
    code =
      code.slice(0, at) +
      `
      const batch = ctx.algorithm?._qsKeys;
      if (batch && !PSD.subscr && ctx.isPrimKey && ctx.table.schema.primKey.keyPath &&
          !ctx.filter && !ctx.or && !ctx.replayFilter && !ctx.valueMapper &&
          ctx.dir === 'next' && !ctx.keysOnly && !ctx.unique && ctx.limit === Infinity &&
          trans.mode === 'readonly' && ctx.table.db._options._qsPlain) {
        const keys = Array.from(new Set(batch));
        const core = ctx.table.core;
        // A primary key is unique. Seek to the next desired key directly,
        // skipping all records in between. Retain native key comparison for
        // mixed key types. The transaction belongs to the surrounding read.
        const query = {index:core.schema.primaryKey, range:ctx.range};
        function fallback() {
          if (typeof navigator !== 'undefined' && /Chrome[/]/.test(navigator.userAgent))
            return core.getMany({trans, keys}).then(rows => rows.filter(row => row !== undefined));
          return core.openCursor({trans,query,values:true}).then(cursor => {
            const rows = [];
            let i = 0;
            if (!cursor) return rows;
            return cursor.start(() => {
              const key = cursor.key;
              while (i < keys.length && key !== keys[i] && cmp(key, keys[i]) > 0) i++;
              if (key === keys[i]) {
                rows.push(cursor.value);
                i++;
              }
              if (i === keys.length) cursor.stop();
              else cursor.continue(keys[i]);
            }).then(() => rows);
          });
        }
        if (keys.length < 12) return fallback();
        // Only read a whole range after verifying that it contains no other
        // keys in this transaction. Even a single unrequested BLOB can be large.
        return core.query({trans,query,values:false,limit:keys.length+1}).then(({result})=>{
          if (result.length === keys.length && result.every((k,i)=>k===keys[i]))
            return core.query({trans,query,values:true,limit:keys.length}).then(r=>r.result);
          return fallback();
        });
      }
      ` +
      code.slice(at)
  }
  if (name === 'live-query/cache/signalSubscribers.ts') {
    // Keep a task boundary for optimistic updates and batch all synchronous
    // invalidations. Timer clamping can postpone a burst behind unrelated work.
    code = patch(code, '    setTimeout(() => {', '    const notify = () => {')
    code = patch(
      code,
      '    }, 0);',
      `    };
    if (typeof MessageChannel === 'undefined') {
      setTimeout(notify, 0);
    } else {
      const {port1, port2} = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        port2.close();
        notify();
      };
      port2.postMessage(0);
    }`,
    )
  }
  if (name === 'live-query/live-query.ts') {
    // start() may synchronously unsubscribe. Register before executing the
    // querier so that even a synchronous mutation or unsubscribe is observed.
    code = patch(code, '    let startedListening = false;', '')
    code = patch(
      code,
      '    observer.start &&',
      '    let startedListening = false;\n    observer.start &&',
    )
    code = patch(code, '      const ret = execute(ctx);', '')
    code = patch(
      code,
      '      Promise.resolve(ret).then(',
      `      let ret;
      try { ret = execute(ctx); }
      catch (error) { ret = Promise.reject(error); }
      Promise.resolve(ret).then(`,
    )
    // Cache and storage listeners can both invalidate one subscription in the
    // same turn. Invalidate immediately, coalesce only until the microtask,
    // then start from the latest snapshot. A later commit gets its own run.
    code = patch(
      code,
      'const doQuery = () => execInGlobalContext(_doQuery);',
      `
      let generation = 0, queued = false;
      const doQuery = () => {
        if (closed || queued) return;
        queued = true;
        ++generation;
        queueMicrotask(() => {
          queued = false;
          if (!closed) execInGlobalContext(_doQuery);
        });
      };`,
    )
    code = patch(
      code,
      '      accumMuts = {};\n      const subscr:',
      '      const run = generation;\n      accumMuts = {};\n      const subscr:',
    )
    code = code.replaceAll(
      'if (closed || ctx.signal.aborted)',
      'if (run !== generation || closed || ctx.signal.aborted)',
    )
    // A stale failure can also belong to a newly observed range where a
    // mutation arrived before its first successful delivery.
    code = patch(
      code,
      '          hasValue = false;',
      '          if (obsSetsOverlap(subscr, accumMuts)) return doQuery(); hasValue = false;',
    )
    // An abort handler can itself cancel a subscription. Do not run a dead query.
    code = patch(
      code,
      '      abortController = new AbortController();',
      '      if (closed || run !== generation) return;\n      abortController = new AbortController();',
    )
    // A superseded or unsubscribed async run must never replace the last
    // published value. Check the signal AND the final observation set first.
    code = patch(code, 'hasValue = true;\n          currentValue = result;', '')
    code = patch(
      code,
      'accumMuts = {};\n              execInGlobalContext(',
      'accumMuts = {}; hasValue = true; currentValue = result; execInGlobalContext(',
    )
  }
  if (name === 'globals/constants.ts') code = patch(code, "'{version}'", "'4.4.7'")
  return code
}
