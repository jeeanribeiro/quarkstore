<script setup>
import { ref, computed, onMounted } from 'vue'
import { withBase } from 'vitepress'

const dataset = ref('downstream-linux')
const engine = ref('chromium')
const metric = ref('p50')
const runs = ref({})
const error = ref(false)
const labels = {
  settingsSave: 'JupyterLite · Save 96 settings',
  settingsList: 'JupyterLite · List settings 3 times',
  filesSave: 'Excalidraw · Save 48 files',
  filesLoad: 'Excalidraw · Load files 3 times',
  libraryRoundTrip: 'Excalidraw · Save and read the library 10 times',
  restore: 'Open JupyterLite and restore the workspace',
  command: 'Toggle scrollbar theming and read it back',
  lists: 'List all 90 settings 3 times',
}
const sources = {
  'downstream-linux': 'Application modules · Dec 15',
  'jupyterlite-linux': 'JupyterLite app · Dec 15',
  'downstream-chromium-repeat-linux': 'Module repeat · Dec 15',
  'jupyterlite-repeat-linux': 'Workspace repeat · Dec 15',
  applications: 'Application modules · Archive',
  jupyterlite: 'JupyterLite app · Archive',
  repeat: 'Chromium repeat · Archive',
}
const current = computed(() => dataset.value.endsWith('-linux'))
const path = (key) => withBase((key.endsWith('-linux') ? '/dec15/' : '/scoped/') + key + '.json')
const data = computed(() => runs.value[dataset.value])
const ui = computed(() => dataset.value.startsWith('jupyterlite'))
const engines = computed(() => data.value?.results || data.value?.engines || {})
const chosen = computed(() => engines.value[engine.value])
const rows = computed(() => {
  const raw = chosen.value?.results || chosen.value || {}
  return Object.entries(raw).filter(([id]) => id in labels)
})
onMounted(async () => {
  try {
    const responses = await Promise.all(
      Object.keys(sources).map(async (key) => {
        const r = await fetch(path(key))
        if (!r.ok) throw Error()
        return [key, await r.json()]
      }),
    )
    runs.value = Object.fromEntries(responses)
  } catch {
    error.value = true
  }
})
</script>

<template>
  <div class="lab" data-testid="applications">
    <div class="panel">
      <div class="buttons">
        <select v-model="dataset" aria-label="Application comparison" @change="engine = 'chromium'">
          <option v-for="(name, key) in sources" :key="key" :value="key">{{ name }}</option>
        </select>
        <select v-model="engine" aria-label="Application engine">
          <option v-for="(_, key) in engines" :key="key" :value="key">{{ key }}</option>
        </select>
        <select v-model="metric" aria-label="Application percentile">
          <option value="p50">Median</option>
          <option value="p95">95th percentile</option>
        </select>
      </div>
      <p v-if="error" role="alert">Unable to load the application results. Check the JSON files.</p>
      <p v-else-if="!chosen">Loading paired measurements…</p>
      <template v-else>
        <p>
          {{ engine }} {{ chosen.version }} · {{ current ? 'Linux' : 'Windows' }} x64 ·
          {{ ui ? data.rounds : data.settings.rounds }} pairs ·
          <a :href="path(dataset)" download>Download samples</a>
        </p>
        <p>Time in milliseconds. Lower is better. Wins count pairs where QuarkStore finished first.</p>
        <div class="comparison" aria-live="polite">
          <div v-for="[key, row] in rows" :key="key" class="workload">
            <strong>{{ labels[key] }}</strong>
            <div class="timings">
              <span
                >{{
                  key.startsWith('files') || key === 'libraryRoundTrip' ? 'idb-keyval' : 'localForage'
                }}
                <b>{{ row[metric][0].toFixed(1) }}</b></span
              >
              <span
                >QuarkStore <b>{{ row[metric][1].toFixed(1) }}</b></span
              >
              <span
                >Wins <b>{{ row.wins }} / {{ (row.samples || row.pairs).length }}</b></span
              >
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.workload {
  padding: 14px 0;
  border-top: 1px solid var(--vp-c-divider);
  font-size: 14px;
}
.workload:last-child {
  padding-bottom: 0;
}
.timings {
  display: grid;
  grid-template-columns: 1fr 1fr 0.8fr;
  gap: 6px;
  margin-top: 8px;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
  color: var(--vp-c-text-2);
  font-size: 13px;
}
.timings b {
  display: block;
  color: var(--vp-c-text-1);
  font-size: 16px;
}
.buttons select {
  min-width: 0;
  max-width: 100%;
}
</style>
