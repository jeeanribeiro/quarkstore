<script setup>
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { useData, withBase } from 'vitepress'
import { createStore } from 'quarkstore-idb'
import { createCache } from 'quarkstore-idb/cache'
import { createSyncedStore } from 'quarkstore-idb/sync'
import { instrument } from 'quarkstore-idb/devtools'
const props = defineProps({ start: { type: Number, default: 0 } })
const { lang } = useData()
const t = (en, pt) => (lang.value === 'pt-BR' ? pt : en)
const labels = computed(() => [
  t('Storage', 'Dados'),
  'TTL + LRU',
  t('Two tabs', 'Duas abas'),
  'Benchmark',
])
const tab = ref(props.start),
  busy = ref(false),
  error = ref(''),
  ready = ref(false),
  feedback = ref('')
const key = ref('theme'),
  value = ref('"midnight"'),
  rows = ref([]),
  calls = ref(0)
const ttl = ref(15),
  cacheKey = ref('photo-1'),
  cached = ref([]),
  total = ref(0)
const changes = ref([]),
  peer = ref(''),
  counter = ref(0)
const output = ref([]),
  percent = ref(0),
  count = ref(100)
let db,
  cache,
  sync,
  id,
  group,
  watch,
  metrics,
  refresh,
  dead = false,
  owned = false
const printable = (v) => (v === undefined ? 'undefined' : JSON.stringify(v))
function edit(row) {
  key.value = row[0]
  value.value = printable(row[1])
}
const stopping = ref(false)
function activate(i) {
  tab.value = i
  error.value = ''
  feedback.value = ''
}
async function act(fn) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  feedback.value = ''
  try {
    await fn()
  } catch (e) {
    error.value = e.message || String(e)
  } finally {
    busy.value = false
  }
}
async function storage(action, k = key.value) {
  if (action === 'set') await db.set(k, JSON.parse(value.value))
  if (action === 'get')
    feedback.value = 'get(' + JSON.stringify(k) + ') → ' + printable(await db.get(k))
  if (action === 'delete') await db.delete(k)
  if (action === 'clear') await db.clear()
  rows.value = await db.entries()
  calls.value = metrics.stats().calls
}
async function inspect() {
  const info = await cache.stats()
  total.value = info.bytes
  const now = Date.now()
  cached.value = cached.value.filter((item) => now < item.end)
}
async function touch(k, write) {
  let end
  if (write) {
    if (!Number.isInteger(ttl.value) || ttl.value < 1 || ttl.value > 3600)
      throw Error(t('Use 1 to 3600 seconds', 'Use de 1 a 3600 segundos'))
    end = Date.now() + ttl.value * 1000
    await cache.set(k, { end }, { ttl: ttl.value * 1000 })
    cacheKey.value = 'photo-' + (Number(k.split('-').at(-1) || 0) + 1 || 1)
  } else end = (await cache.get(k))?.end
  const next = cached.value.filter((x) => x.key !== k)
  if (end) next.push({ key: k, end })
  cached.value = next.slice(-3)
  await inspect()
}
async function change() {
  counter.value = await sync.update('n', (n) => (n ?? 0) + 1)
}
async function run() {
  stopping.value = false
  percent.value = 0
  output.value = []
  if (!window.QuarkBench)
    await new Promise((resolve, reject) => {
      const s = document.createElement('script')
      s.src = withBase('/bench.js')
      s.onload = resolve
      s.onerror = () => reject(Error('bench.js'))
      document.head.append(s)
    })
  const data = await window.QuarkBench.run(
    {
      count: count.value,
      rounds: 3,
      select: [
        'localForage',
        'idb-keyval',
        'Dexie',
        'QuarkStore',
        'QuarkStore auto',
        'QuarkStore many',
      ],
    },
    (p) => {
      if (dead || stopping.value)
        throw Error(
          t('Benchmark stopped after the current method.', 'Teste interrompido após o método atual.'),
        )
      percent.value = Math.round((100 * p.current) / p.total)
    },
  )
  const med = (list) => [...list].sort((a, b) => a - b)[1]
  output.value = Object.entries(data.samples).map(([label, values]) => ({
    label,
    read: med(values.read),
    write: med(values.write),
  }))
}
onMounted(() =>
  act(async () => {
    id = crypto.randomUUID()
    const q = new URLSearchParams(location.search).get('peer')
    group = q && /^[0-9a-f-]{36}$/.test(q) ? q : id
    owned = group === id
    if (!owned) activate(2)
    peer.value = location.pathname + '?peer=' + group + '#playground'
    metrics = instrument(createStore({ name: 'qs-demo-' + id }))
    db = metrics.store
    cache = createCache({ name: id, maxEntries: 3 })
    if ('BroadcastChannel' in window) {
      sync = createSyncedStore({ name: 'qs-tabs-' + group })
      watch = sync.watch('n', () => {
        sync
          .get('n')
          .then((n) => {
            counter.value = n ?? 0
            changes.value = [
              new Date().toLocaleTimeString() + '  ·  n = ' + counter.value,
              ...changes.value,
            ].slice(0, 5)
          })
          .catch((e) => (error.value = e.message))
      })
      counter.value = (await sync.get('n')) ?? 0
    }
    if (dead) return
    ready.value = true
    refresh = setInterval(() => {
      if (tab.value === 1 && !busy.value && cached.value.length)
        inspect().catch((e) => (error.value = e.message))
    }, 600)
    window.addEventListener('pagehide', hide)
  }),
)
function hide(event) {
  if (!event.persisted) cleanup()
}
function cleanup() {
  if (dead) return
  dead = true
  clearInterval(refresh)
  window.removeEventListener('pagehide', hide)
  watch?.()
  db?.close()
  cache?.close()
  sync?.close()
  if (id && globalThis.indexedDB) {
    indexedDB.deleteDatabase('qs-demo-' + id)
    indexedDB.deleteDatabase('quarkstore-cache:' + id)
    if (owned) indexedDB.deleteDatabase('qs-tabs-' + group)
  }
}
onUnmounted(cleanup)
</script>
<template>
  <div class="lab">
    <div class="tabs" :aria-label="t('Demos', 'Demonstrações')">
      <button v-for="(label, i) in labels" :key="i" :aria-pressed="tab === i" @click="activate(i)">
        {{ label }}
      </button>
    </div>
    <div class="panel">
      <p v-if="error" role="alert" class="error">{{ error }}</p>
      <fieldset :disabled="busy || !ready">
        <template v-if="tab === 0">
          <div class="two">
            <div>
              <label>{{ t('Key', 'Chave') }}<input v-model="key" /></label>
              <label
                >{{ t('Value · JSON', 'Valor · JSON')
                }}<textarea v-model="value" rows="3" spellcheck="false" />
              </label>
              <div class="buttons">
                <button class="primary" @click="act(() => storage('set'))">set</button
                ><button @click="act(() => storage('get'))">get</button
                ><button @click="act(() => storage('delete'))">delete</button
                ><button @click="act(() => storage('clear'))">clear</button>
              </div>
              <output aria-live="polite">{{ feedback }}</output>
            </div>
            <div class="screen">
              <div class="status">
                <i></i> INDEXEDDB <span>{{ calls }} {{ t('calls', 'chamadas') }}</span>
              </div>
              <pre><span>await</span> db.set({{JSON.stringify(key)}}, {{value}})
<span>await</span> db.entries()</pre>
              <div class="divider">{{ t('Records', 'Registros') }} · {{ rows.length }}</div>
              <button class="record" v-for="r in rows" :key="r[0]" @click="edit(r)">
                {{ JSON.stringify(r[0]) }} → {{ printable(r[1]) }}
              </button>
              <div v-if="!rows.length" class="dim">
                {{ t('Use set to save a value.', 'Use set para salvar um valor.') }}
              </div>
            </div>
          </div>
        </template>
        <template v-else-if="tab === 1">
          <p>
            {{
              t(
                'Three slots. Select a record to make it most recent. A fourth write evicts the oldest.',
                'Três espaços. Selecione um registro para torná-lo o mais recente. A quarta gravação remove o menos usado recentemente.',
              )
            }}
          </p>
          <div class="buttons">
            <label>{{ t('Key', 'Chave') }}<input v-model="cacheKey" /></label
            ><label>TTL (s)<input v-model.number="ttl" type="number" min="1" max="3600" /></label
            ><button class="primary" @click="act(() => touch(cacheKey, true))">set</button>
          </div>
          <div class="divider">LRU → MRU · {{ total }} B</div>
          <div class="buttons">
            <button v-for="c in cached" :key="c.key" @click="act(() => touch(c.key, false))">
              {{ c.key }} · {{ Math.max(0, Math.ceil((c.end - Date.now()) / 1000)) }}s
            </button>
          </div>
        </template>
        <template v-else-if="tab === 2">
          <p>
            {{
              t(
                'Open a linked tab and increment the shared counter here or there. Only keys and change types travel over BroadcastChannel.',
                'Abra uma aba vinculada e incremente o contador em qualquer uma delas. Apenas as chaves e o tipo da alteração circulam pelo BroadcastChannel.',
              )
            }}
          </p>
          <div class="buttons">
            <button :disabled="!sync" class="primary" @click="act(change)">
              n = {{ counter }} / +1</button
            ><a :href="peer" target="_blank" rel="noopener"
              >{{ t('Open linked tab', 'Abrir aba vinculada') }} ↗</a
            >
          </div>
          <p v-if="ready && !sync">BroadcastChannel {{ t('unavailable', 'indisponível') }}</p>
          <output v-for="(event, i) in changes" :key="i">{{ event }}</output>
        </template>
        <template v-else>
          <p>
            {{
              t(
                'Concurrent calls or one atomic batch. Median of 3 runs after a warm-up. Each string has 512 ASCII characters. Lower is faster.',
                'Chamadas concorrentes ou um lote atômico. Mediana de 3 rodadas após aquecimento. Cada texto tem 512 caracteres ASCII. Menor é melhor.',
              )
            }}
          </p>
          <div class="buttons">
            <select
              v-model.number="count"
              @change="output = []"
              :aria-label="t('Records', 'Registros')"
            >
              <option v-for="n in [1, 100, 1000]" :value="n">
                {{ n }} {{ n === 1 ? t('record', 'registro') : t('records', 'registros') }}
              </option></select
            ><button class="primary" @click="act(run)">
              {{ busy ? percent + '%' : t('Run benchmark', 'Executar teste') }}
            </button>
          </div>
          <progress v-if="busy" max="100" :value="percent" />
          <table v-if="output.length" class="data">
            <thead>
              <tr>
                <th>{{ t('Method', 'Método') }}</th>
                <th>{{ t('Write', 'Gravação') }} (ms)</th>
                <th>{{ t('Read', 'Leitura') }} (ms)</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in output" :key="row.label">
                <td>{{ row.label }}</td>
                <td>{{ row.write.toFixed(2) }}</td>
                <td>{{ row.read.toFixed(2) }}</td>
              </tr>
            </tbody>
          </table>
        </template>
      </fieldset>
      <div class="buttons" v-if="busy && ready && tab === 3">
        <button :disabled="stopping" @click="stopping = true">
          {{
            stopping
              ? t('Finishing current method…', 'Terminando o método atual…')
              : t('Stop test', 'Parar teste')
          }}
        </button>
      </div>
    </div>
  </div>
</template>
