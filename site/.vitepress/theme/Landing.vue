<script setup>
import { withBase } from 'vitepress'
import { ref } from 'vue'
import Orbit from './Orbit.vue'
import sizes from '../../data/sizes.json'
const copied = ref(false)
const prefix = withBase('/')
const install = 'npm install ./quarkstore-idb-1.0.0-rc.4.tgz'
async function copy() {
  try {
    await navigator.clipboard.writeText(install)
    copied.value = true
    setTimeout(() => (copied.value = false), 2000)
  } catch {
    window.prompt('Copy', install)
  }
}
</script>
<template>
  <main class="home">
    <div class="space">
      <section class="hero wrap">
        <div class="lead">
          <span class="chip"><i></i>v1.0.0-rc.4 <b> / </b> RELEASE CANDIDATE</span>
          <h1>Quark<span>Store</span></h1>
          <h2>Tiny footprint. Atomic batches.</h2>
          <p>
            Typed IndexedDB for JavaScript and TypeScript. Keep writes independent, opt into batching or
            bring your localForage data along.
          </p>
          <div class="actions">
            <a class="action main" :href="prefix + 'guide.html'">Get started <span>→</span></a
            ><a class="action alt" href="#playground">Try it live <span>↓</span></a>
          </div>
          <div class="install">
            <span>$</span><code>{{ install }}</code
            ><button @click="copy" aria-label="Copy install command">
              <span v-if="copied">✓</span
              ><svg
                v-else
                width="19"
                height="19"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
              >
                <rect x="6" y="6" width="11" height="11" rx="2" />
                <path d="M13 4V3H3v10h1" />
              </svg>
            </button>
          </div>
          <a class="download" :href="withBase('/quarkstore-idb-1.0.0-rc.4.tgz')" download
            >Download the package first ↘</a
          >
        </div>
        <div class="universe">
          <Orbit /><span class="axis a">+</span><span class="axis b">+</span
          ><span class="axis c">+</span><span class="axis d">+</span>
        </div>
      </section>
    </div>
    <div class="wrap">
      <section class="db-banner">
        <div><strong>QuarkStore DB</strong><small>DEVELOPER PREVIEW</small>
        <p>Starting a new project? Define typed tables, query indexes and keep views up to date.</p></div>
        <a class="action main" :href="prefix + 'db.html'">Explore DB →</a>
      </section>
      <section class="metrics">
        <div>
          <strong>{{ (sizes.index.gzip / 1000).toFixed(2) }} <small>KB</small></strong
          ><span>Core · min + gzip</span>
        </div>
        <div><strong>0</strong><span>Runtime dependencies</span></div>
        <div>
          <strong>{{ (sizes['core+compat'].gzip / 1000).toFixed(2) }} <small>KB</small></strong
          ><span>Core + compat · gzip</span>
        </div>
        <div><strong>MIT</strong><span>Open source license</span></div>
      </section>
      <section id="playground" class="feature">
        <div class="eyebrow">01 / PLAYGROUND</div>
        <h2>Run it in this browser</h2>
        <p>Real transactions in a temporary database. Your records stay on this device.</p>
        <Lab />
      </section>
      <section class="feature more">
        <div class="eyebrow">02 / EXPLORE</div>
        <h2>Choose your starting point</h2>
        <p>
          Five package previews passed 32/32 checks on each phone.
          <a :href="prefix + 'databases.html#physical-device-checks'">View iPhone and Android results →</a>
        </p>
        <div class="paths">
          <a
            v-for="row in [
              ['migration', 'localForage', 'Check your migration'],
              ['examples', 'React · Vue · Svelte', 'Adapt an example'],
              ['benchmarks', 'p50 / p95', 'Explore the evidence'],
            ]"
            :key="row[0]"
            :href="prefix + row[0] + '.html'"
            ><span>{{ row[1] }} ↗</span><strong>{{ row[2] }}</strong></a
          >
        </div>
      </section>
    </div>
  </main>
</template>
