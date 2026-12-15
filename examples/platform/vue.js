import { createApp, ref, h } from 'vue'
import { database, table } from '@quarkstore/db'
import { useQuery, useMutation } from '@quarkstore/vue'
import { createWorkerCodec } from '@quarkstore/wasm'
import { createFramedCodec } from '@quarkstore/wasm/frames'
import { root } from './model.js'
const db = database('quark-demo-library', {
  version: 1,
  tables: { docs: table().primaryKey('id').index('name') },
})
let worker
function codec() {
  return createFramedCodec((worker ??= createWorkerCodec()))
}
createApp({
  setup() {
    const term = ref(''),
      compress = ref(true)
    const { data, error } = useQuery(() =>
      db.docs.between('name', term.value, term.value + '\uffff').limit(100),
    )
    const upload = useMutation(async (files) => {
      for (const file of files) {
        const packed = compress.value
        const bytes = packed ? await codec().encode(new Uint8Array(await file.arrayBuffer())) : file
        await db.docs.put({
          id: file.name,
          name: file.name.toLowerCase(),
          packed,
          size: file.size,
          bytes,
          type: file.type,
        })
      }
    })
    async function save(row) {
      const blob = row.packed
        ? new Blob([await codec().decode(row.bytes)], { type: row.type })
        : row.bytes
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = row.id
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    }
    return () =>
      h('section', [
        h(
          'p',
          'Choose local files, then search by filename prefix. Matching names replace previous versions.',
        ),
        h('label', [
          h('input', {
            type: 'checkbox',
            checked: compress.value,
            onChange: (e) => (compress.value = e.target.checked),
          }),
          ' Compress with a Wasm worker',
        ]),
        h('p', [
          h('input', { type: 'file', multiple: true, onChange: (e) => upload.mutate(e.target.files) }),
          h('input', {
            placeholder: 'Search filenames',
            onInput: (e) => (term.value = e.target.value.toLowerCase()),
          }),
        ]),
        h(
          'output',
          upload.loading.value
            ? 'Importing…'
            : String(upload.error.value ?? error.value ?? data.value.length + ' documents'),
        ),
        ...data.value.map((row) =>
          h('article', { key: row.id }, [
            h('strong', row.id),
            h('p', row.size + ' → ' + (row.packed ? row.bytes.length : row.size) + ' bytes'),
            h('button', { onClick: () => save(row) }, 'Download'),
            h('button', { onClick: () => db.docs.delete(row.id) }, 'Remove'),
          ]),
        ),
      ])
  },
}).mount(root)
