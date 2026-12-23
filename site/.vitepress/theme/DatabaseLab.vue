<script setup>
import { withBase } from 'vitepress'
import { ref, computed, onMounted } from 'vue'
import { version as dbVersion } from '../../../packages/db/package.json'
const datasets = {
  'candidate-summary': '2.0.0-rc.1 · 100 pairs',
  'related-summary': '2.0.0-rc.1 · related rows and live results',
  'stable-summary': '1.0 · 100 pairs',
  summary: 'Preview · volume and apps',
}
const run = ref('candidate-summary'),
  rows = ref({})
const samples = computed(() => rows.value[run.value] ?? [])
const files = ref([]),
  sizes = ref({}),
  engine = ref(''),
  size = ref(''),
  baseline = ref('dexie'),
  context = ref('worker'),
  tool = ref('esbuild')
function choose() {
  // Related rows ran in one context per browser.
  if (run.value === 'related-summary') context.value = ''
  reset()
}
function reset() {
  if (!options('baseline').includes(baseline.value)) baseline.value = 'dexie'
  if (!options('size').includes(size.value)) size.value = ''
  if (!options('name').includes(engine.value)) engine.value = ''
}
const link = (name) => withBase('/platform/' + name)
const read = (name) => fetch(link(name + '.json')).then((r) => r.json())
onMounted(async () => {
  const names = Object.keys(datasets)
  const [manifest, bytes, ...results] = await Promise.all(['manifest', 'sizes', ...names].map(read))
  files.value = manifest
  sizes.value = bytes
  rows.value = Object.fromEntries(names.map((name, i) => [name, results[i]]))
})
const options = (key) => [
  ...new Set(
    samples.value.filter((r) => !context.value || context.value === r.context).map((x) => x[key]),
  ),
]
const visible = computed(() =>
  samples.value.filter(
    (r) =>
      (!context.value || r.context === context.value) &&
      (!engine.value || engine.value === r.name) &&
      (!size.value || r.size === size.value) &&
      r.baseline === baseline.value,
  ),
)
const pct = (v) => ((v - 1) * 100).toFixed(1) + '%'
defineProps({ panel: String })
</script>
<template>
  <div class="db-lab">
    <template v-if="panel === 'archives'">
      <div v-for="file of files" :key="file.name" class="file">
        <a :href="link(file.archive)" download>{{ file.archive }}</a><a
          :href="link(file.archive + '.sha256')"
          download
          >SHA-256</a
        >
      </div>
    </template>
    <template v-else>
      <h3>Bundle size in bytes · DB {{ dbVersion }}</h3>
      <label
        >Bundler
        <select v-model="tool">
          <option value="esbuild">esbuild</option>
          <option value="rollup">Rollup + Terser</option>
        </select></label
      >
      <table>
        <thead>
          <tr>
            <th>Feature</th>
            <th>Minified</th>
            <th>gzip</th>
            <th>Brotli</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, name) in sizes" :key="name">
            <td>{{ name }}</td>
            <td v-for="key in ['min', 'gzip', 'brotli']" :key="key">{{ row[tool]?.[key] ?? '—' }}</td>
          </tr>
        </tbody>
      </table>
      <p>
        Bytes per entry point. React, Vue and Svelte are peers. Each row measures its own exports.
        <a :href="link('sizes.json')" download>Download sizes</a>
      </p>
      <h3>Time per operation in milliseconds</h3>
      <p>
        Choose a browser and a baseline to compare. Page runs on the main thread. Worker runs in the
        background. The adapter baseline is @quarkstore/dexie, while Dexie is the original library.
        Dexie has no joins, so the related rows have a baseline for each
        <a
          href="https://github.com/jeeanribeiro/quarkstore/tree/feat/safer-queries-and-sync/bench/db#related-rows-totals-and-live-results"
          >way to write them</a
        >.
      </p>
      <div class="filters">
        <label
          >Dataset<select v-model="run" @change="choose">
            <option v-for="(label, name) in datasets" :key="name" :value="name">{{ label }}</option>
          </select></label
        >
        <label
          >Context
          <select v-model="context" @change="reset">
            <option value="worker">Worker</option>
            <option value="page">Page</option>
            <option value="">All</option>
          </select></label
        >
        <label
          >Browser
          <select v-model="engine">
            <option value="">All</option>
            <option v-for="opt in options('name')" :key="opt">{{ opt }}</option>
          </select></label
        >
        <label
          >Rows
          <select v-model="size">
            <option value="">All</option>
            <option v-for="opt in options('size').sort((a, b) => a - b)" :value="opt" :key="opt">
              {{ opt }}
            </option>
          </select></label
        >
        <label
          >Baseline
          <select v-model="baseline">
            <option v-for="opt in options('baseline')" :key="opt">{{ opt }}</option>
          </select></label
        >
      </div>
      <p aria-live="polite">
        {{ visible.length }} comparisons. A negative change means less time. Select a run to download
        its raw data.
      </p>
      <p>
        <strong>p50</strong> is the median time. At <strong>p95</strong>, 95% of operations finished
        within the time shown. Wins count pairs where QuarkStore took less time. The 95% confidence
        interval shows the uncertainty in the estimated change.
      </p>
      <div class="scroll" tabindex="0">
        <table>
          <thead>
            <tr>
              <th>Run</th>
              <th>Rows</th>
              <th>Operation</th>
              <th>p50</th>
              <th>p95</th>
              <th>Baseline p50</th>
              <th>Wins</th>
              <th>Change</th>
              <th>95% CI</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in visible" :key="r.file + r.size + r.operation + r.baseline">
              <td>
                <a :href="link(r.file)" download>{{ r.name }} · {{ r.context }}</a>
              </td>
              <td>{{ r.size }}</td>
              <td>{{ r.operation }}</td>
              <td>{{ r.p50 }}</td>
              <td>{{ r.p95 }}</td>
              <td>{{ r.base }}</td>
              <td>{{ r.wins }}/{{ r.pairs }}</td>
              <td>{{ pct(r.ratio) }}</td>
              <td>{{ pct(r.low) }} to {{ pct(r.high) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <a :href="link(run + '.json')" download>Download every comparison</a>
    </template>
  </div>
</template>
<style scoped>
.db-lab {
  border: 1px solid var(--vp-c-divider);
  padding: 16px;
  border-radius: 14px;
}
.file,
.filters {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 9px 0;
}
.file + .file {
  border-top: 1px solid var(--vp-c-divider);
}
.file a {
  overflow-wrap: anywhere;
}
.scroll {
  max-height: 480px;
  overflow: auto;
  margin-bottom: 12px;
}
table {
  margin: 12px 0;
  white-space: nowrap;
}
.scroll table {
  overflow: visible;
}
select {
  padding: 5px 10px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  color: var(--vp-c-brand-1);
  background: var(--vp-c-bg);
}
h3:first-child {
  margin-top: 0;
}
</style>
