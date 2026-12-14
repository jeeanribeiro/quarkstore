<script setup>
import { ref, computed } from 'vue'
import { useData } from 'vitepress'
const { lang } = useData()
const t = (a, b) => (lang.value === 'pt-BR' ? b : a)
const draft = ref(
  "import localforage from 'localforage'\nconst db = localforage.createInstance({ name: 'notes', storeName: 'drafts' })\nawait db.getItem('today')",
)
const name = ref('notes'),
  store = ref('drafts'),
  driver = ref(false),
  backup = ref(false)
const known =
  'createInstance config ready driver supports setDriver getItem setItem removeItem clear length key keys iterate dropInstance'.split(
    ' ',
  )
const methods = computed(() => [
  ...new Set([...draft.value.matchAll(/\.(\w+)\s*\(/g)].map((m) => m[1])),
])
const review = computed(() => methods.value.filter((m) => !known.includes(m)))
const bad = computed(() =>
  /WEBSQL|LOCALSTORAGE|webSQLStorage|localStorageWrapper|defineDriver|setItems|getItems|removeItems|localforage-/i.test(
    draft.value,
  ),
)
const code = computed(
  () =>
    "import { createInstance } from 'quarkstore-idb/compat'\n\nconst db = createInstance({\n  name: " +
    JSON.stringify(name.value) +
    ',\n  storeName: ' +
    JSON.stringify(store.value) +
    ',\n  existingOnly: true\n})\nawait db.ready()\nconsole.log(await db.length())',
)
function detect() {
  const detectKey = (k) =>
    draft.value.match(new RegExp('\\b' + k + '\\s*:\\s*([\\x22\\x27])([^\\x22\\x27]+)\\1'))?.[2]
  name.value = detectKey('name') ?? 'localforage'
  store.value = detectKey('storeName') ?? 'keyvaluepairs'
  driver.value = backup.value = false
}
</script>
<template>
  <div class="lab migrate">
    <div class="panel">
      <label
        >{{ t('Paste a short snippet without credentials', 'Cole um trecho curto sem credenciais')
        }}<textarea spellcheck="false" rows="6" v-model="draft" maxlength="20000" @input="detect" />
      </label>
      <p>
        {{
          t(
            'Local pattern matching only. Code is never run or uploaded. Dynamic names, aliases and comments may mislead the scan.',
            'Análise local por padrões. O código fica aqui e nunca é executado. Nomes dinâmicos, apelidos e comentários podem confundir a análise.',
          )
        }}
      </p>
      <div class="divider">{{ t('Recognized', 'Reconhecidos') }}</div>
      <output>{{ methods.filter((m) => known.includes(m)).join(' · ') || '—' }}</output>
      <p v-if="bad" class="error" role="alert">
        {{
          t(
            'Stop. A fallback, plugin or custom driver needs a separate migration.',
            'Pare. Há sinais de driver alternativo ou plugin que exige migração separada.',
          )
        }}
      </p>
      <p v-if="review.length">
        {{ t('Review manually', 'Revise manualmente') }} · {{ review.join(', ') }}
      </p>
      <div class="two">
        <label>name<input v-model="name" @input="driver = false" /></label
        ><label>storeName<input v-model="store" @input="driver = false" /></label>
      </div>
      <label class="check"
        ><input type="checkbox" v-model="driver" />{{
          t('I verified the active driver, names and origin.', 'Conferi driver ativo, nomes e origem.')
        }}</label
      >
      <label class="check"
        ><input type="checkbox" v-model="backup" />{{
          t('I tested my backup and rollback.', 'Testei backup e reversão.')
        }}</label
      >
      <div class="divider">{{ t('Read probe', 'Teste de leitura') }}</div>
      <pre v-if="driver && backup && !bad && name && store">{{ code }}</pre>
      <p v-else>
        {{
          t(
            'Complete the checks to generate the snippet.',
            'Conclua as verificações para gerar o trecho.',
          )
        }}
      </p>
    </div>
  </div>
</template>
