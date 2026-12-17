<script setup>
import { ref } from 'vue'

const results = ref([])
const busy = ref(false)
const error = ref('')
async function compare() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  const name = 'quark-index-demo-' + Date.now() + '-' + Math.random()
  let db
  try {
    const { database, table } = await import('@quarkstore/db')
    const tasks = () => table().primaryKey('id').index(['status', 'due'])
    db = database(name, {
      version: 1,
      tables: { compound: tasks(), both: tasks().index('status') },
    })
    const rows = [
      { id: 1, status: 'open', due: 1 },
      { id: 2, status: 'open' },
    ]
    await db.transaction(['compound', 'both'], (tx) => {
      tx.compound.bulkPut(rows)
      tx.both.bulkPut(rows)
    })
    results.value = await Promise.all(
      [db.compound, db.both].map(async (store) => {
        const query = store.where({ status: 'open' })
        const { index, requires } = query.explain()
        return { index, requires, count: (await query.toArray()).length }
      }),
    )
  } catch (e) {
    error.value = 'The comparison needs access to IndexedDB. ' + e.message
  } finally {
    db?.close()
    if (db && typeof indexedDB !== 'undefined') indexedDB.deleteDatabase(name)
    busy.value = false
  }
}
</script>

<template>
  <section class="comparison" aria-label="Index comparison">
    <button :disabled="busy" @click="compare">
      {{ busy ? 'Reading tasks…' : 'Compare indexes' }}
    </button>
    <span>Two open tasks · One missing due date</span>
    <div aria-live="polite">
      <p v-if="error">{{ error }}</p>
      <div v-if="results.length" class="plans">
        <div v-for="result in results" :key="result.index">
          <code>{{ result.index }}</code>
          <strong>{{ result.count }} of 2 tasks</strong>
          <span>{{
            result.requires.length
              ? 'Requires ' + result.requires.join(', ')
              : 'No extra fields required'
          }}</span>
        </div>
      </div>
    </div>
    <small>Both queries run in a temporary IndexedDB database in this browser.</small>
  </section>
</template>

<style scoped>
.comparison {
  padding: 1.2rem;
  border: 1px solid var(--outline);
  border-radius: 14px;
  background: var(--panel);
}
button {
  margin-right: 0.7rem;
  padding: 0.55rem 1rem;
  border-radius: 9px;
  background: var(--vp-c-brand-3);
  color: white;
  font-weight: 700;
}
button:hover {
  background: #116457;
}
button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
}
.plans {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  gap: 0.7rem;
  margin-top: 1rem;
}
.plans div {
  padding: 1rem;
  border-radius: 10px;
  border: 1px solid var(--outline);
  background: var(--vp-c-bg);
}
strong {
  display: block;
  margin-top: 0.5rem;
  font-size: 1.25rem;
}
span,
small {
  display: inline-block;
  margin-top: 0.5rem;
  font-size: 0.84rem;
  color: var(--fog);
}
</style>
