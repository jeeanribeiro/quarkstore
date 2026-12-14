# API

## createStore

```ts
import { createStore } from 'quarkstore-idb'
const db = createStore({
  name: 'quarkstore',
  storeName: 'kv',
  batching: 'independent',
  onBlocked: name => console.warn(name)
})
```

O exemplo mostra os padrões e um callback opcional. Uma alteração de esquema bloqueada aguarda o fechamento da conexão na outra aba. O QuarkStore fecha conexões quando a versão muda e reabre sob demanda. Tipos disponíveis incluem `Store<S>`, `Options`, `Key<S>`, `Pair<S>` e `Change`.

| Método | Resultado |
| --- | --- |
| `get(key)` | Valor ou `undefined` se ausente. Use `has` para distinguir um undefined gravado. |
| `set(key, value)` | Insere ou substitui. Resolve com void. Evite alterar o objeto antes da confirmação. |
| `has(key)` / `count()` | Booleano para a chave ou quantidade de registros. |
| `delete(key)` / `clear()` | Remove a chave ou todos os itens desta store. |
| `keys()` | Chaves de texto na ordem do IndexedDB. |
| `entries({ after, limit })` | Pares [chave, valor]. Parâmetros opcionais. Cursor exclusivo e limite inteiro positivo. Cada página faz uma nova leitura. |
| `getMany(keys)` | Valores na ordem de entrada, com repetições e ausências. |
| `setMany(pairs)` / `deleteMany(keys)` | Uma transação atômica. Em chaves repetidas prevalece a última gravação. |
| `update(key, fn)` | Leitura, transformação síncrona e gravação atômicas. Retorna o novo valor. Exceções e promessas cancelam a transação. |
| `close()` | Síncrono. Operações pendentes concluem. Novas chamadas falham. Crie outra instância para reabrir. |

```js
let after
for (;;) {
  const page = await db.entries({ after, limit: 100 })
  if (!page.length) break
  console.log(page)
  after = page[page.length - 1][0]
}
```

## /cache

```js
import { createCache } from 'quarkstore-idb/cache'
const cache = createCache({
  name: 'feed', ttl: 60_000, maxEntries: 250, maxBytes: 2_000_000
})
await cache.set('front', ['a', 'b'], { ttl: 30_000 })
console.log(await cache.get('front'), await cache.stats())
console.log(await cache.purge())
cache.close()
```

Cada nome possui seu banco. Use os mesmos limites e cálculo de tamanho em todas as abas. O TTL conta milissegundos a partir da gravação. Omitir o TTL permite guardar sem prazo e zero expira imediatamente. Ler renova a ordem LRU e mantém o prazo. Operações removem expirados na transação, inclusive `stats()` e `purge()`. Não há temporizador de fundo. `purge` retorna a quantidade removida. `delete(key)` e `clear()` só afetam esse cache.

`stats()` retorna count e bytes lógicos. O cálculo padrão usa o tamanho do JSON em UTF-8 ou bytes de buffers, arrays tipados e blobs de nível superior. Forneça `sizeOf(value, key)` para tipos especiais, mapas, conjuntos ou ciclos. Chaves, índices e metadados ficam de fora. Os limites de itens e bytes são opcionais. Os itens menos recentemente usados saem primeiro. Um valor acima do limite rejeita a operação e reverte a transação. Falhas de cota do navegador também são propagadas.

## /sync

```js
import { createSyncedStore } from 'quarkstore-idb/sync'
const preferences = createSyncedStore({ name: 'preferences' })
const off = preferences.watch('theme', event => console.log(event))
await preferences.set('theme', 'dark')
off()
preferences.close()
```

Use `watch(null, fn)` para todas as chaves. Operações confirmadas enviam `{ type, keys }` localmente e pelo BroadcastChannel a instâncias correspondentes. Clear alcança todos. Os valores ficam no banco. Releia a chave para obter o estado atual. Os avisos servem para invalidar dados em ouvintes ativos e podem ser perdidos. Escritas diretas, pelo núcleo ou por outras bibliotecas não geram esses eventos.

Ao chamar `close()`, os ouvintes locais param imediatamente. Enquanto a página permanecer aberta, a instância termina de enviar os avisos das gravações já aceitas que forem confirmadas. Operações canceladas não enviam avisos. Aguarde a conclusão das gravações antes de fechar a aba ou navegar.

## /devtools

```js
import { instrument } from 'quarkstore-idb/devtools'
const tools = instrument(db)
await tools.store.count()
console.log(tools.stats(), await tools.estimate())
tools.reset()
```

Agrega calls, errors, totalMs e maxMs em memória. Sem registro de chaves, valores ou telemetria. A estimativa considera toda a origem quando disponível. Durações concorrentes se sobrepõem.

## /compat

Veja [migração](./migration) para padrões, métodos e limitações.
