<script setup>
import { computed, ref, onMounted } from 'vue'
import { withBase } from 'vitepress'

const platform = ref('linux')
const engine = ref('chromium')
const metric = ref('p50')
const runs = ref({})
const failed = ref(false)
const source = (os) => withBase('/dec15/excalidraw-batch-' + os + '.json')
const data = computed(() => runs.value[platform.value])
const chosen = computed(() => data.value?.engines[engine.value])
const labels = ['idb-keyval', 'Previous', 'Direct', 'Batch']
const change = (values) => {
  const pct = (values[3] / values[2] - 1) * 100
  return Math.abs(pct).toFixed(1) + '% ' + (pct < 0 ? 'less time' : pct > 0 ? 'more time' : 'change')
}
onMounted(async () => {
  for (const os of ['linux', 'windows']) {
    try {
      const response = await fetch(source(os))
      if (!response.ok) throw Error()
      runs.value[os] = await response.json()
    } catch {
      failed.value = true
    }
  }
})
</script>

<template>
  <div class="lab file-study" data-testid="file-study">
    <div class="panel">
      <div class="buttons">
        <select aria-label="File test platform" v-model="platform" @change="engine = 'chromium'">
          <option value="linux">Linux</option>
          <option value="windows">Windows</option>
        </select>
        <select aria-label="File test browser" v-model="engine">
          <option v-for="(_, key) in data?.engines" :key="key" :value="key">{{ key }}</option>
        </select>
        <select aria-label="File test percentile" v-model="metric">
          <option value="p50">Median</option>
          <option value="p95">95th percentile</option>
        </select>
      </div>
      <p v-if="failed" role="alert">Some samples could not be loaded.</p>
      <template v-if="chosen">
        <p>
          {{ engine }} {{ chosen.version }} · 40 trials per method ·
          <a :href="source(platform)" download>Download raw samples</a>
        </p>
        <div aria-live="polite">
          <section v-for="study in chosen.stats" :key="study.method">
            <strong>{{
              study.method === 'save' ? 'Save 48 files' : 'Load 48 files three times'
            }}</strong>
            <div class="meter" v-for="(ms, i) in study[metric]" :key="i">
              <span>{{ labels[i] }}</span>
              <span class="track"
                ><span :style="{ width: (100 * ms) / Math.max(...study[metric]) + '%' }"
              /></span>
              <b>{{ ms.toFixed(1) }} ms</b>
            </div>
            <small>Batch vs direct · {{ change(study[metric]) }}</small>
          </section>
        </div>
      </template>
      <p v-else>Loading file measurements…</p>
    </div>
  </div>
</template>

<style scoped>
section {
  border-top: 1px solid var(--vp-c-divider);
  padding: 16px 0 8px;
}
.meter {
  display: grid;
  grid-template-columns: 76px 1fr 78px;
  gap: 6px;
  align-items: center;
  margin: 7px 0;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.meter b {
  text-align: right;
}
.track,
.track span {
  display: block;
  height: 8px;
  border-radius: 4px;
}
.track {
  background: var(--vp-c-divider);
}
.track span {
  background: var(--vp-c-text-3);
}
.meter:last-of-type .track span {
  background: var(--vp-c-brand-1);
}
small {
  color: var(--vp-c-text-2);
}
.buttons select {
  min-width: 0;
  max-width: 100%;
}
</style>
