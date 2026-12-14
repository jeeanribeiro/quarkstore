<script setup>
import { computed, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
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
    : v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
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
          >Browser engine
          <select v-model="engine" data-testid="lab-engine">
            <option value="chromium">Chromium</option>
            <option value="firefox">Firefox</option>
            <option value="webkit">WebKit</option>
          </select></label
        >
        <label v-if="current?.fresh"
          >Database
          <select v-model="useFresh" data-testid="lab-database">
            <option :value="false">Reused</option>
            <option :value="true">New per run</option>
          </select>
        </label>
      </div>
      <p role="alert" v-if="error">{{ error }}</p>
      <template v-if="current">
        <p>{{ current.version }} · {{ current.platform }} · {{ current.cpu }}</p>
        <div class="divider">Storage engine · median ms</div>
        <p>{{ storage.config.n }} operations per run · {{ storage.config.rounds }} measured runs</p>
        <div class="scroll">
          <table class="data" data-testid="lab-core">
            <thead>
              <tr>
                <th>Operation</th>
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
        <p>Above 1× favors RC4. Repeated writes cycle through one key per ten operations.</p>
        <div class="divider">Full round trip · 5 runs · {{ current.codecVersion }}</div>
        <div class="buttons">
          <label
            >Content<select v-model="kind" data-testid="lab-kind">
              <option value="catalog">JSON catalog</option>
              <option value="binary">Random bytes</option>
            </select></label
          >
          <label
            >Size<select v-model.number="size" data-testid="lab-size">
              <option v-for="n in [1000, 10000, 100000, 1000000, 10000000]" :value="n">
                {{ bytes(n) }}
              </option>
            </select></label
          >
        </div>
        <p>Median latency in ms, lowest first. Each row includes all four stages.</p>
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
                <th>Encode</th>
                <th>Write</th>
                <th>Read</th>
                <th>Decode</th>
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
        <div class="divider">Payload and memory</div>
        <div class="scroll">
          <table class="data">
            <thead>
              <tr>
                <th>Method</th>
                <th>Encoded</th>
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
        <div class="divider">Cold module sample</div>
        <div class="scroll">
          <table class="data">
            <thead>
              <tr>
                <th>Wasm</th>
                <th>gzip</th>
                <th>Compile (ms)</th>
                <th>Instantiate (ms)</th>
                <th>First use (ms)</th>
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
