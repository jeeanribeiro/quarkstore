<script setup>
import { computed, onMounted, ref } from 'vue'
import { useData, withBase } from 'vitepress'
const { lang } = useData()
const t = (a, b) => (lang.value === 'pt-BR' ? b : a)
const names = {
  native: 'IndexedDB',
  utf8: 'JSON / UTF-8',
  gzip: 'Gzip · Web API',
  lz4: 'LZ4 · Wasm',
  zstd: 'Zstd · Wasm',
  msgpack: 'MessagePack · Wasm',
}
const state = ref(),
  error = ref(''),
  engine = ref('chromium'),
  useFresh = ref(false),
  kind = ref('catalog'),
  size = ref(10000000)
const current = computed(() => state.value?.[engine.value])
const fresh = computed(() => useFresh.value && current.value?.fresh)
const storage = computed(() => fresh.value || current.value)
const rows = computed(() =>
  current.value.rows
    .filter((r) => r.size === size.value && r.kind === kind.value)
    .sort((a, b) => a.total - b.total),
)
const largest = computed(() => Math.max(0.01, ...rows.value.map((r) => r.total)))
const fmt = (v, digits = 2) =>
  v == null
    ? '—'
    : v.toLocaleString(lang.value, { minimumFractionDigits: digits, maximumFractionDigits: digits })
const bytes = (n) =>
  n === null
    ? '—'
    : n >= 1000000
      ? fmt(n / 1000000) + ' MB'
      : n >= 1000
        ? fmt(n / 1000, 1) + ' kB'
        : n + ' B'
onMounted(async () => {
  try {
    const response = await fetch(withBase('/lab/summary.json'))
    if (!response.ok) throw Error('HTTP ' + response.status)
    state.value = await response.json()
  } catch (e) {
    error.value = e.message
  }
})
</script>
<template>
  <div class="lab research">
    <div class="panel">
      <div class="buttons">
        <label
          >{{ t('Browser engine', 'Motor do navegador') }}
          <select v-model="engine" data-testid="lab-engine">
            <option value="chromium">Chromium</option>
            <option value="firefox">Firefox</option>
            <option value="webkit">WebKit</option>
          </select></label
        >
        <label v-if="current?.fresh"
          >{{ t('Database', 'Banco de dados') }}
          <select v-model="useFresh" data-testid="lab-database">
            <option :value="false">{{ t('Reused', 'Reutilizado') }}</option>
            <option :value="true">{{ t('New per run', 'Novo a cada rodada') }}</option>
          </select>
        </label>
      </div>
      <p role="alert" v-if="error">{{ error }}</p>
      <template v-if="current">
        <p>{{ current.version }} · {{ current.platform }} · {{ current.cpu }}</p>
        <div class="divider">
          {{ t('Storage engine · median ms', 'Armazenamento · mediana em ms') }}
        </div>
        <p>
          {{ storage.config.n }} {{ t('operations per run', 'operações por rodada') }} ·
          {{ storage.config.rounds }} {{ t('measured runs', 'rodadas medidas') }}
        </p>
        <div class="scroll">
          <table class="data" data-testid="lab-core">
            <thead>
              <tr>
                <th>{{ t('Operation', 'Operação') }}</th>
                <th v-if="!fresh">RC2</th>
                <th>RC3</th>
                <th>RC4</th>
                <th>RC3 / RC4</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in storage.timings" :key="r.scenario">
                <td>{{ r.scenario }}</td>
                <td v-if="!fresh">{{ fmt(r.rc2.p50) }}</td>
                <td>{{ fmt(r.rc3.p50) }}</td>
                <td>{{ fmt(r.candidate.p50) }}</td>
                <td :class="r.rc3.p50 > r.candidate.p50 ? 'gain' : 'cost'">
                  {{ r.candidate.p50 ? fmt(r.rc3.p50 / r.candidate.p50) + '×' : '—' }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          {{
            t(
              'Above 1× favors RC4. Repeated writes cycle through one key per ten operations.',
              'Acima de 1× favorece a RC4. Nos lotes com repetição, cada chave recebe dez gravações.',
            )
          }}
        </p>
        <div class="divider">
          {{ t('Full round trip · 5 runs', 'Ciclo completo · 5 rodadas') }} · {{ current.codecVersion }}
        </div>
        <div class="buttons">
          <label
            >{{ t('Content', 'Conteúdo')
            }}<select v-model="kind" data-testid="lab-kind">
              <option value="catalog">{{ t('JSON catalog', 'Catálogo JSON') }}</option>
              <option value="binary">{{ t('Random bytes', 'Bytes aleatórios') }}</option>
            </select></label
          >
          <label
            >{{ t('Size', 'Tamanho')
            }}<select v-model.number="size" data-testid="lab-size">
              <option v-for="n in [1000, 10000, 100000, 1000000, 10000000]" :value="n">
                {{ bytes(n) }}
              </option>
            </select></label
          >
        </div>
        <p>
          {{
            t(
              'Median latency in ms, lowest first. Each row includes all four stages.',
              'Latência mediana em ms, da menor para a maior. Cada barra inclui as quatro etapas.',
            )
          }}
        </p>
        <div data-testid="lab-bars">
          <div v-for="r in rows" :key="r.method" class="bar">
            <span>{{ names[r.method] }}</span>
            <div>
              <div
                :class="{ qs: r.total === rows[0].total }"
                :style="{ width: (100 * r.total) / largest + '%' }"
              ></div>
            </div>
            <span>{{ fmt(r.total) }}</span>
          </div>
        </div>
        <div class="scroll">
          <table class="data">
            <thead>
              <tr>
                <th>ms</th>
                <th>{{ t('Encode', 'Codif.') }}</th>
                <th>{{ t('Write', 'Gravar') }}</th>
                <th>{{ t('Read', 'Ler') }}</th>
                <th>{{ t('Decode', 'Decod.') }}</th>
                <th>p95</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in rows" :key="r.method">
                <td>{{ names[r.method] }}</td>
                <td v-for="key in ['encode', 'write', 'read', 'decode', 'p95']" :key="key">
                  {{ fmt(r[key]) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="divider">{{ t('Payload and memory', 'Dados e memória') }}</div>
        <div class="scroll">
          <table class="data">
            <thead>
              <tr>
                <th>{{ t('Method', 'Método') }}</th>
                <th>{{ t('Encoded', 'Codificado') }}</th>
                <th>Wasm</th>
                <th>Δ heap JS</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in rows" :key="r.method">
                <td>{{ names[r.method] }}</td>
                <td>{{ bytes(r.bytes) }}</td>
                <td>{{ r.wasmBytes ? bytes(r.wasmBytes) : '—' }}</td>
                <td>{{ bytes(r.heapDelta) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="divider">{{ t('Cold module sample', 'Amostra de inicialização') }}</div>
        <div class="scroll">
          <table class="data">
            <thead>
              <tr>
                <th>Wasm</th>
                <th>gzip</th>
                <th>{{ t('Compile', 'Compilar') }} (ms)</th>
                <th>{{ t('Instantiate', 'Instanciar') }} (ms)</th>
                <th>{{ t('First use', '1º uso') }} (ms)</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(m, key) in current.startup" :key="key">
                <td>{{ key }}</td>
                <td>{{ bytes(current.sizes[key + '.wasm'].gzip) }}</td>
                <td>{{ fmt(m.compileMs) }}</td>
                <td>{{ fmt(m.instanceMs) }}</td>
                <td>{{ fmt(m.firstRoundTripMs) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>
          <a :href="withBase('/lab/engine-' + engine + '.json')" download>IndexedDB JSON ↘</a> ·
          <a :href="withBase('/lab/codecs-' + engine + '.json')" download>Wasm JSON ↘</a>
        </p>
      </template>
    </div>
  </div>
</template>
<style scoped>
.research .gain {
  color: var(--accent);
  font-weight: 700;
}
.research .cost {
  color: #976110;
}
.dark .research .cost {
  color: #ffca80;
}
.research .buttons label {
  max-width: 100%;
}
.research .buttons select {
  margin-top: 6px;
}
.research .data {
  white-space: nowrap;
  margin-bottom: 8px;
  font-size: 12px;
}
.research .data td,
.research .data th {
  padding: 8px 6px;
}
.research .bar {
  grid-template-columns: 155px 1fr 74px;
}
@media (max-width: 520px) {
  .research .bar {
    grid-template-columns: 110px 1fr 60px;
  }
  .research .panel {
    padding: 13px;
  }
}
</style>
