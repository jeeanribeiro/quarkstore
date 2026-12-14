<script setup>
import { ref, computed, watch, onMounted } from 'vue'
import { withBase } from 'vitepress'
const files = {
  'idb-apps': 'tldraw and Workbox · idb 8',
  'idb-apps-firefox-repeat': 'tldraw and Workbox · 100 Firefox pairs',
  'idb-apps-firefox-snapshot': 'tldraw · 100 Firefox pairs',
  'idb-apps-firefox': 'tldraw and Workbox · Firefox repeat',
  'idb-apps-legacy': 'tldraw and Workbox · idb 7',
  'tldraw-editor': 'tldraw editor · idb 7',
  'vue-todo': 'Vue todo example · Dexie 4',
  'vue-todo-legacy': 'Vue todo example · Dexie 3',
  'dexie-apps': 'LobeChat · Dexie 4',
  'dexie-apps-legacy': 'LobeChat · Dexie 3',
  'dexie-apps-chromium': 'LobeChat · Chromium repeat',
  'vue-todo-webkit-repeat': 'Vue todo · 100 Windows WebKit pairs',
  'vue-todo-firefox-repeat': 'Vue todo · 100 Firefox pairs',
  'dexie-apps-firefox-repeat': 'LobeChat · 100 Firefox pairs',
  'dexie-apps-firefox': 'LobeChat · Firefox repeat',
}
const names = {
  toggle: 'Toggle a task through DOM update',
  sort: 'Sort by newest through DOM update',
  snapshot: 'Save a full drawing',
  change: 'Save shape changes',
  load: 'Restore drawing records',
  timestamps: 'Fetch cache timestamps',
  queueIndex: 'Read an offline queue by index',
  queueDelete: 'Delete queued entries',
  mount: 'Mount editor with saved shapes',
  edit: 'Apply changes through commit',
  write: 'First shape write through commit',
  batch: 'Update adjacent messages',
  sparse: 'Update every fourth message',
  thread: 'Query a conversation',
  messages: 'Read all messages',
  topic: 'Read a topic',
}
const key = ref('idb-apps')
const engine = ref('chromium')
const metric = ref('p50')
const samples = ref()
const error = ref(false)
const link = computed(() => withBase('/scoped/' + key.value + '.json'))
const engines = computed(() => samples.value?.engines ?? { chromium: samples.value })
const result = computed(() => engines.value[engine.value])
const count = computed(() => result.value?.options?.rounds ?? result.value?.rounds)
function pairedSummary(row) {
  const pairs = row.samples ?? row.pairs
  const deltas = pairs.map(([a, b]) => b - a).sort((a, b) => a - b)
  const median = deltas[Math.ceil(deltas.length / 2) - 1]
  const tied = deltas.filter((v) => v === 0).length
  const value = (median > 0 ? '+' : '') + median.toFixed(2)
  return (
    'Median paired change ' +
    value +
    ' ms · ' +
    tied +
    ' tied · ' +
    (pairs.length - row.wins - tied) +
    ' slower'
  )
}
async function load() {
  engine.value = 'chromium'
  samples.value = null
  error.value = false
  const source = link.value
  try {
    const response = await fetch(source)
    if (!response.ok) throw Error()
    const data = await response.json()
    if (link.value === source) {
      if (data.engines) engine.value = Object.keys(data.engines)[0]
      samples.value = data
    }
  } catch {
    if (link.value === source) error.value = true
  }
}
onMounted(load)
watch(link, load)
</script>
<template>
  <section class="lab" data-testid="database-results">
    <div class="panel">
      <div class="buttons">
        <select v-model="key" aria-label="Database workload">
          <option v-for="(label, id) in files" :value="id" :key="id">{{ label }}</option>
        </select>
        <select v-model="engine" aria-label="Browser engine">
          <option v-for="(_, id) in engines" :value="id" :key="id">{{ id }}</option>
        </select>
        <select v-model="metric" aria-label="Percentile">
          <option value="p50">Median</option>
          <option value="p95">95th percentile</option>
        </select>
      </div>
      <p v-if="error" role="alert">Could not load the results.</p>
      <p v-else-if="!result">Loading paired samples…</p>
      <div v-else aria-live="polite">
        <p>
          {{ engine }} {{ result.version }} · {{ count }} pairs · <a download :href="link">Raw JSON</a>
        </p>
        <p v-if="result.options?.compact">
          Smaller Windows WebKit workload. Compare only within this panel.
        </p>
        <div v-for="(row, id) in result.results" :key="id" class="trial">
          <strong>{{ names[id] }}</strong>
          <div class="stats">
            <span
              >Original <b>{{ row[metric][0].toFixed(1) }} ms</b></span
            >
            <span
              >QuarkStore <b>{{ row[metric][1].toFixed(1) }} ms</b></span
            >
            <span
              >Wins <b>{{ row.wins }} / {{ count }}</b></span
            >
          </div>
          <small>{{ pairedSummary(row) }}</small>
        </div>
      </div>
    </div>
  </section>
</template>
<style scoped>
.buttons select {
  max-width: 100%;
  min-width: 0;
}
.trial {
  font-size: 14px;
  padding: 13px 0;
  border-top: 1px solid var(--vp-c-divider);
}
.stats {
  display: grid;
  grid-template-columns: 1fr 1fr 0.7fr;
  column-gap: 4px;
  line-height: 1.6;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--vp-c-text-2);
}
.trial small {
  display: block;
  margin-top: 5px;
  color: var(--vp-c-text-2);
  line-height: 1.45;
  font-variant-numeric: tabular-nums;
}
.stats b {
  display: block;
  color: var(--vp-c-text-1);
}
</style>
