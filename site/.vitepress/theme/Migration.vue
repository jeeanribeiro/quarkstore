<script setup>
import { ref, computed } from 'vue'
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
    ',\n  existingOnly: true\n})\ntry {\n  await db.ready()\n  console.log(await db.length())\n} finally {\n  db.close()\n}',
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
        >Paste a short snippet without credentials<textarea
          spellcheck="false"
          rows="6"
          v-model="draft"
          maxlength="20000"
          @input="detect"
        />
      </label>
      <p>
        Local pattern matching only. Code is never run or uploaded. Dynamic names, aliases and comments
        may mislead the scan.
      </p>
      <div class="divider">Recognized</div>
      <output>{{ methods.filter((m) => known.includes(m)).join(' · ') || '—' }}</output>
      <p v-if="bad" class="error" role="alert">
        Stop. A fallback, plugin or custom driver needs a separate migration.
      </p>
      <p v-if="review.length">Review manually · {{ review.join(', ') }}</p>
      <div class="two">
        <label>name<input v-model="name" @input="driver = false" /></label
        ><label>storeName<input v-model="store" @input="driver = false" /></label>
      </div>
      <label class="check"
        ><input type="checkbox" v-model="driver" />I verified the active driver, names and
        origin.</label
      >
      <label class="check"
        ><input type="checkbox" v-model="backup" />I tested my backup and rollback.</label
      >
      <div class="divider">Read the record count with quarkstore-idb/compat</div>
      <pre v-if="driver && backup && !bad && name && store">{{ code }}</pre>
      <p v-else>
        Verify both items to generate the snippet. The code reads the count without creating a store.
      </p>
    </div>
  </div>
</template>
