<script setup>
import { withBase } from 'vitepress'
import { ref } from 'vue'
import Orbit from './Orbit.vue'
import IndexDemo from './IndexDemo.vue'
import sizes from '../../../bench/db/sizes.json'
const copied = ref(false)
const prefix = withBase('/')
const install = 'npm install @quarkstore/db'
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
          <span class="chip"><i></i>v1.0.0 <b> / </b> STABLE</span>
          <h1>Quark<span>Store</span></h1>
          <h2>Typed IndexedDB. Built for offline.</h2>
          <p>
            Define a schema, query an index and keep your UI in sync. A local database for JavaScript
            and TypeScript with zero runtime dependencies.
          </p>
          <div class="actions">
            <a class="action main" :href="prefix + 'db'">Get started <span>→</span></a
            ><a class="action alt" href="#query">Run a query <span>↓</span></a>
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
          <a class="download" :href="withBase('/platform/quarkstore-db-1.0.0.tgz')" download
            >Download .tgz ↘</a
          >
          <a class="download agent" :href="prefix + 'agents'">Agent guide ↗</a>
        </div>
        <div class="universe">
          <Orbit /><span class="axis a">+</span><span class="axis b">+</span
          ><span class="axis c">+</span><span class="axis d">+</span>
        </div>
      </section>
    </div>
    <div class="wrap">
      <section class="metrics">
        <div>
          <strong>{{ (sizes.DB.esbuild.gzip / 1000).toFixed(2) }} <small>KB</small></strong
          ><span>Database · min + gzip</span>
        </div>
        <div><strong>0</strong><span>Runtime dependencies</span></div>
        <div>
          <strong
            >{{ (Math.round(sizes['DB + live'].esbuild.gzip / 10) / 100).toFixed(2) }}
            <small>KB</small></strong
          ><span>DB + live queries · gzip</span>
        </div>
        <div><strong>MIT</strong><span>Database license</span></div>
      </section>
      <IndexDemo />
      <section id="playground" class="feature">
        <div class="eyebrow">02 / KEY-VALUE PLAYGROUND</div>
        <h2>Explore key-value storage</h2>
        <p>Real transactions in a temporary database. Your records stay on this device.</p>
        <Lab />
      </section>
      <section class="feature more">
        <div class="eyebrow">03 / EXPLORE</div>
        <h2>Choose your starting point</h2>
        <p>
          Explore the <a :href="prefix + 'packages'">package guide</a> for existing apps.
          <a :href="prefix + 'databases#physical-device-checks'">View iPhone and Android results →</a>
        </p>
        <div class="paths">
          <a
            v-for="row in [
              ['migration', 'localForage', 'Check your migration'],
              ['db', 'React · Vue · Svelte', 'Run a sample app'],
              ['db-benchmarks', 'p50 / p95', 'Explore the evidence'],
            ]"
            :key="row[0]"
            :href="prefix + row[0]"
            ><span>{{ row[1] }} ↗</span><strong>{{ row[2] }}</strong></a
          >
        </div>
      </section>
      <section class="answers" aria-label="Common questions">
        <h2>Common questions</h2>
        <details>
          <summary>What is QuarkStore DB?</summary>
          <p>
            QuarkStore DB is a typed local database for JavaScript and TypeScript. It runs directly on
            IndexedDB and supports indexed queries, atomic transactions and schema migrations.
          </p>
        </details>
        <details>
          <summary>Can I use it without a server?</summary>
          <p>
            Yes. Local reads and writes work offline. Add
            <a :href="prefix + 'platform/sync'">the sync client and server</a> only when you need to
            replicate changes across devices.
          </p>
        </details>
        <details>
          <summary>Can I keep an existing storage API?</summary>
          <p>
            Use the <a :href="prefix + 'packages'">compatibility packages</a> for localForage,
            idb-keyval, idb or Dexie. Test your own drivers, schema and extensions on a copy before
            switching.
          </p>
        </details>
        <a class="download" :href="prefix + 'answers'">Read all answers →</a>
      </section>
    </div>
  </main>
</template>
