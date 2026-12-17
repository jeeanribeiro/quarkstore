# Key-value examples

Use **`quarkstore-idb`** for the examples below. For indexed tasks and reactive queries, [run the DB examples](./db#run-an-application) for React, Vue or Svelte.

The snippets share a small JavaScript store. Use one instance per owner and close it on disposal.

```js
// notes.js
import { createStore } from 'quarkstore-idb'
export const openNotes = () => createStore({ name: 'notes' })
```

## React / Next.js

```jsx
'use client'
import { useEffect, useState } from 'react'
import { openNotes } from './notes'

export default function Preview() {
  const [text, show] = useState('…')
  useEffect(() => {
    const db = openNotes()
    let active = true
    db.get('draft').then(v => { if (active) show(v ?? '') })
      .catch(e => { if (active) show(e.message) })
    return () => { active = false; db.close() }
  }, [])
  return <p>{text}</p>
}
```

## Vue

```vue
<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
import { openNotes } from './notes'
const text = ref('')
let db
onMounted(async () => {
  db = openNotes()
  try { text.value = await db.get('draft') ?? '' }
  catch (e) { text.value = e.message }
})
onUnmounted(() => db?.close())
</script>
<template><p>{{ text }}</p></template>
```

## Svelte

```svelte
<script>
  import { onMount } from 'svelte'
  import { openNotes } from './notes'
  let text = $state('')
  onMount(() => {
    const db = openNotes()
    db.get('draft').then(v => text = v ?? '').catch(e => text = e.message)
    return () => db.close()
  })
</script>
<p>{text}</p>
```

## PWA / offline

Stage edits locally with a unique ID. On reconnect, have the server deduplicate that ID, confirm receipt and only then delete the stored edit. The application owns retry logic, authentication and conflicts.

```js
const db = openNotes()
await db.set(crypto.randomUUID(), { text: 'new note' })
for (const [id, edit] of await db.entries({ limit: 50 })) {
  if (id === 'draft') continue
  const response = await fetch('/edits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': id },
    body: JSON.stringify(edit)
  })
  if (response.ok) await db.delete(id)
}
db.close()
```
