<script setup>
import { ref, computed, onMounted, watch } from 'vue'
import { withBase } from 'vitepress'
import sizes from '../../data/sizes.json'
const engine = ref('chromium'),
  release = ref('linux'),
  results = ref(),
  id = ref(0),
  error = ref('')
const sample = computed(() => results.value?.scenarios[id.value])
const archives = { linux: '/rc4/linux/', rc4: '/rc4/', rc1: '/' }
const path = computed(() => withBase(archives[release.value]))
const source = computed(() => path.value + engine.value + '.json')
async function load() {
  const target = source.value
  results.value = null
  error.value = ''
  id.value = 0
  try {
    const response = await fetch(target)
    if (!response.ok) throw Error('HTTP ' + response.status)
    const json = await response.json()
    if (target === source.value) results.value = json
  } catch (e) {
    if (target === source.value) error.value = e.message
  }
}
onMounted(load)
watch(source, load)
const pct = (a, p = 0.5) => [...a].sort((a, b) => a - b)[Math.ceil(a.length * p) - 1]
const ms = (v) => v.toFixed(2)
const max = computed(() =>
  Math.max(0.01, ...Object.values(sample.value.samples).map((r) => pct(r.write))),
)
const speed = computed(() => {
  const d = sample.value.samples
  if (!d.localForage) return NaN
  return pct(d.localForage.write) / pct(d['QuarkStore auto'].write)
})
const independent = computed(() => {
  const d = sample.value.samples
  if (!d.localForage || !d.QuarkStore) return NaN
  return pct(d.localForage.write) / pct(d.QuarkStore.write)
})
</script>
<template>
  <div class="lab">
    <div class="panel">
      <div class="buttons">
        <select v-model="release" aria-label="Release">
          <option value="linux">RC4 · Linux</option>
          <option value="rc4">RC4 · Windows</option>
          <option value="rc1">RC1 · archive</option>
        </select>
        <select v-model="engine" aria-label="Engine">
          <option v-for="n in ['chromium', 'firefox', 'webkit']">{{ n }}</option>
        </select>
        <select v-if="results" v-model.number="id" aria-label="Scenario">
          <option v-for="(s, i) in results.scenarios" :key="i" :value="i">
            {{ s.count }} × {{ s.kind }} ·
            {{ s.serial ? 'sequential' : 'concurrent' }}
          </option>
        </select>
      </div>
      <p v-if="error" role="alert">{{ error }}</p>
      <template v-if="sample">
        <p>
          {{ results.engine }} {{ results.version }} · {{ results.platform }} {{ results.arch }} ·
          {{ results.cpu }} · {{ new Date(results.date).toLocaleDateString('en-US') }}
        </p>
        <p>
          {{ sample.rounds }} measured runs · {{ sample.warmup }}
          {{ sample.warmup === 1 ? 'warm-up' : 'warm-ups' }} ·
          <a :href="source" download>Raw JSON ↘</a> ·
          <a :href="path + 'results.csv'" download>All engines CSV ↘</a>
        </p>
        <div class="divider">Write time · median (ms)</div>
        <div class="bar" v-for="(v, k) in sample.samples" :key="k">
          <span>{{ k }}</span>
          <div>
            <div
              :class="{ qs: k.startsWith('Quark') }"
              :style="{ width: (100 * pct(v.write)) / max + '%' }"
            ></div>
          </div>
          <span>{{ ms(pct(v.write)) }}</span>
        </div>
        <p v-if="Number.isFinite(speed) && Number.isFinite(independent)">
          Write time ratio<br />
          localForage / QuarkStore = <strong>{{ independent.toFixed(2) }}×</strong><br />
          localForage / QuarkStore auto = <strong>{{ speed.toFixed(2) }}×</strong>
        </p>
        <p v-if="sample.count === 1000 && !sample.serial && speed < 3" class="error">
          Auto batching missed the 3× release target in this run.
        </p>
        <p
          v-if="
            sample.count === 1000 &&
            !sample.serial &&
            pct(sample.samples['QuarkStore many'].write) >
              1.25 * pct(sample.samples['idb-keyval'].write)
          "
          class="error"
        >
          setMany exceeded the target of 1.25× the idb-keyval write time.
        </p>
        <div class="scroll">
          <table class="data">
            <thead>
              <tr>
                <th>ms</th>
                <th>W p50</th>
                <th>W p95</th>
                <th>R p50</th>
                <th>R p95</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(v, k) in sample.samples" :key="k">
                <td>{{ k }}</td>
                <td v-for="n in [pct(v.write), pct(v.write, 0.95), pct(v.read), pct(v.read, 0.95)]">
                  {{ ms(n) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p>QuarkStore · first / second get · {{ ms(sample.cold) }} / {{ ms(sample.warm) }} ms</p>
      </template>
    </div>
  </div>
  <h2>Bundle sizes in bytes</h2>
  <table>
    <thead>
      <tr>
        <th>Entry</th>
        <th>Min</th>
        <th>gzip</th>
        <th>Brotli</th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="(v, k) in sizes" :key="k">
        <td>{{ k === 'index' ? 'QuarkStore' : k }}</td>
        <td>{{ v.min }}</td>
        <td>{{ v.gzip }}</td>
        <td>{{ v.br }}</td>
      </tr>
    </tbody>
  </table>
</template>
