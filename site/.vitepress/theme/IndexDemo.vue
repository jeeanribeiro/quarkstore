<script setup>
import { ref } from 'vue'
import { withBase } from 'vitepress'
const filter = ref('open'),
  rows = ref([]),
  plan = ref(null),
  busy = ref(false),
  error = ref('')
const tasks = [
  { id: 1, title: 'Test offline mode', status: 'open' },
  { id: 2, title: 'Index the task list', status: 'done' },
  { id: 3, title: 'Sync the next edit', status: 'open' },
]
function choose(status) {
  filter.value = status
  plan.value = null
  rows.value = []
}
async function run() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  const name = 'quark-demo-query-' + Date.now() + '-' + Math.random()
  let db
  try {
    const { database, table } = await import('@quarkstore/db')
    db = database(name, { version: 1, tables: { tasks: table().primaryKey('id').index('status') } })
    await db.tasks.bulkPut(tasks)
    const query = db.tasks.where({ status: filter.value }).limit(5)
    rows.value = await query.toArray()
    plan.value = query.explain()
  } catch (e) {
    error.value = 'This demo needs IndexedDB. Check your browser storage settings. ' + e.message
  } finally {
    db?.close()
    if (db && typeof indexedDB !== 'undefined') indexedDB.deleteDatabase(name)
    busy.value = false
  }
}
</script>
<template>
  <section id="query" class="feature">
    <div class="eyebrow">01 / INDEXED QUERY</div>
    <h2>See an index at work</h2>
    <p>
      Choose <strong>open</strong> or <strong>done</strong>, then select <strong>Run query</strong>.
      QuarkStore DB uses the status index to find matching tasks. Each run starts with the same three
      sample records.
    </p>
    <div class="editor">
      <div class="controls">
        <span class="filename">tasks.ts</span>
        <div role="group" aria-label="Filter tasks">
          <button
            v-for="s of ['open', 'done']"
            :key="s"
            :disabled="busy"
            :aria-pressed="s === filter"
            @click="choose(s)"
          >
            {{ s }}
          </button>
        </div>
        <button class="run" @click="run" :disabled="busy">
          {{ busy ? 'Running…' : 'Run query' }} <span aria-hidden="true">▷</span>
        </button>
      </div>
      <div class="split">
        <pre tabindex="0" aria-label="Query source"><code><i>const</i> query = db.tasks
  .<em>where</em>({ status: <b>'{{filter}}'</b> })
  .<em>limit</em>(<b>5</b>)

<i>await</i> query.<em>toArray</em>()
query.<em>explain</em>()</code></pre>
        <div class="result" aria-live="polite" data-testid="query-results">
          <div v-if="error">{{ error }}</div>
          <template v-else-if="plan">
            <strong
              >{{ rows.length }} {{ rows.length === 1 ? 'row' : 'rows' }} · {{ plan.strategy }} on
              {{ plan.fields.join(' + ') }}</strong
            >
            <div class="row" v-for="t in rows" :key="t.id">
              <small>#{{ t.id }}</small
              >{{ t.title }}<b>{{ t.status }}</b>
            </div>
            <details>
              <summary>Query plan</summary>
              <p>
                The index lists tasks by status, so the browser can go directly to the matching rows.
              </p>
              <pre>{{ JSON.stringify(plan, null, 2) }}</pre>
            </details>
          </template>
          <template v-else>
            <strong>All 3 tasks before filtering</strong>
            <div class="row" v-for="t in tasks" :key="t.id">
              <small>#{{ t.id }}</small
              >{{ t.title }}<b>{{ t.status }}</b>
            </div>
          </template>
        </div>
      </div>
    </div>
    <a class="download" :href="withBase('/studio/vanilla.html')">Open the full playground ↗</a>
  </section>
</template>
<style scoped>
.editor {
  border: 1px solid var(--outline);
  background: var(--panel);
  border-radius: 16px;
  overflow: hidden;
}
.controls,
.controls div,
.row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.controls {
  padding: 12px 20px;
  border-bottom: 1px solid var(--outline);
  gap: 16px;
}
.controls div {
  gap: 4px;
}
.filename {
  margin-right: auto;
  color: var(--fog);
  font: 13px var(--vp-font-family-mono);
}
button {
  padding: 5px 12px;
  border-radius: 7px;
  color: var(--fog);
  font-weight: 650;
  font-size: 14px;
}
button[aria-pressed='true'] {
  background: var(--vp-c-brand-soft);
  color: var(--accent);
}
button.run {
  background: var(--primary);
  color: #07291f;
  padding: 6px 16px;
}
button.run span {
  margin-left: 8px;
}
.split {
  display: grid;
  grid-template-columns: 1fr 1fr;
}
pre,
.result {
  min-width: 0;
  padding: 30px;
  overflow: auto;
  font: 14px/1.85 var(--vp-font-family-mono);
}
i,
em {
  font-style: normal;
  color: var(--vp-c-indigo-1);
}
b,
.result strong {
  color: var(--accent);
  font-weight: 550;
}
.result {
  border-left: 1px solid var(--outline);
  background: var(--vp-c-bg);
  font: 14px/1.8 var(--vp-font-family-base);
}
.row {
  padding: 8px 0;
  border-bottom: 1px solid var(--outline);
  font-weight: 600;
}
.row small,
.row b,
summary {
  font: 12px/1.9 var(--vp-font-family-mono);
  color: var(--fog);
}
.row b {
  margin-left: auto;
}
summary {
  cursor: pointer;
  margin-top: 8px;
}
details pre {
  padding: 8px 0;
  font-size: 12px;
}
@media (max-width: 760px) {
  .split {
    grid-template-columns: 1fr;
  }
  .filename {
    display: none;
  }
  .controls {
    justify-content: space-between;
    padding: 10px;
    gap: 4px;
  }
  pre,
  .result {
    padding: 16px;
    font-size: 13px;
  }
  .result {
    border-left: 0;
    border-top: 1px solid var(--outline);
  }
}
</style>
