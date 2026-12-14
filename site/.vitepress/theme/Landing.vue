<script setup>
import { useData, withBase } from 'vitepress'
import { ref, computed } from 'vue'
import Orbit from './Orbit.vue'
import sizes from '../../data/sizes.json'
const { lang } = useData(),
  pt = computed(() => lang.value === 'pt-BR')
const t = (en, br) => (pt.value ? br : en)
const copied = ref(false),
  prefix = computed(() => withBase(pt.value ? '/pt/' : '/'))
const install = 'npm install ./quarkstore-idb-1.0.0-rc.4.tgz'
async function copy() {
  try {
    await navigator.clipboard.writeText(install)
    copied.value = true
    setTimeout(() => (copied.value = false), 2000)
  } catch {
    window.prompt(t('Copy', 'Copiar'), install)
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
          <h2>{{ t('Tiny footprint. Atomic batches.', 'Núcleo leve. Lotes atômicos.') }}</h2>
          <p>
            {{
              t(
                'Typed IndexedDB for JavaScript and TypeScript. Keep writes independent, opt into batching or bring your localForage data along.',
                'IndexedDB para JavaScript e TypeScript, com tipos por chave. Grave de forma independente, ative os lotes ou reutilize seus dados do localForage.',
              )
            }}
          </p>
          <div class="actions">
            <a class="action main" :href="prefix + 'guide.html'"
              >{{ t('Get started', 'Começar') }} <span>→</span></a
            ><a class="action alt" href="#playground"
              >{{ t('Try it live', 'Testar agora') }} <span>↓</span></a
            >
          </div>
          <div class="install">
            <span>$</span><code>{{ install }}</code
            ><button @click="copy" :aria-label="t('Copy install command', 'Copiar comando')">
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
            >{{ t('Download the package first', 'Baixe o pacote antes de instalar') }} ↘</a
          >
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
          <strong>{{ (sizes.index.gzip / 1000).toFixed(2) }} <small>KB</small></strong
          ><span>{{ t('Core · min + gzip', 'Núcleo · min + gzip') }}</span>
        </div>
        <div>
          <strong>0</strong><span>{{ t('Runtime dependencies', 'Dependências em execução') }}</span>
        </div>
        <div>
          <strong>{{ (sizes['core+compat'].gzip / 1000).toFixed(2) }} <small>KB</small></strong
          ><span>{{ t('Core + compat · gzip', 'Núcleo + compat · gzip') }}</span>
        </div>
        <div>
          <strong>MIT</strong><span>{{ t('Open source license', 'Licença de código aberto') }}</span>
        </div>
      </section>
      <section id="playground" class="feature">
        <div class="eyebrow">01 / PLAYGROUND</div>
        <h2>{{ t('Run it in this browser', 'Teste no seu navegador') }}</h2>
        <p>
          {{
            t(
              'Real transactions in a temporary database. Your records stay on this device.',
              'Transações reais em um banco temporário. Os dados ficam neste dispositivo.',
            )
          }}
        </p>
        <Lab />
      </section>
      <section class="feature more">
        <div class="eyebrow">02 / {{ t('EXPLORE', 'EXPLORAR') }}</div>
        <h2>{{ t('Choose your starting point', 'Por onde começar') }}</h2>
        <div class="paths">
          <a
            v-for="row in [
              ['migration', 'localForage', t('Check your migration', 'Planeje a migração')],
              ['examples', 'React · Vue · Svelte', t('Adapt an example', 'Adapte um exemplo')],
              ['benchmarks', 'p50 / p95', t('Explore the evidence', 'Confira as medições')],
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
