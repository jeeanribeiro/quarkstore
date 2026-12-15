import React, { useState, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { useQuery, useMutation } from '@quarkstore/react'
import { workspace, task, seed, root } from './model.js'
const db = workspace('kanban')
const states = ['Open', 'Doing', 'Done']
function Column({ status, filter }) {
  const [size, more] = useState(3)
  const { data, loading, error } = useQuery(
    db.tasks
      .where({ status })
      .orderBy('updated', 'desc')
      .limit(size + 1),
  )
  const move = useMutation((item) =>
    db.tasks.update(item.id, (row) => ({
      ...row,
      updated: Date.now(),
      status: states[(states.indexOf(row.status) + 1) % 3],
    })),
  )
  return (
    <section>
      <h2>{status}</h2>
      {loading
        ? 'Loading…'
        : error
          ? String(error)
          : data
              .slice(0, size)
              .filter((row) => row.title.toLowerCase().includes(filter.toLowerCase()))
              .map((row) => (
                <article key={row.id}>
                  <input
                    aria-label="Edit task"
                    key={row.title}
                    defaultValue={row.title}
                    onBlur={(e) => {
                      const title = e.target.value.trim()
                      if (title && title !== row.title)
                        void db.tasks.update(row.id, (x) => ({ ...x, title }))
                    }}
                  />
                  <button onClick={() => move.mutate(row)}>
                    Move to {states[(states.indexOf(status) + 1) % 3]} →
                  </button>
                </article>
              ))}
      {data.length > size && <button onClick={() => more(size + 3)}>Load more</button>}
    </section>
  )
}
function Board() {
  const [filter, search] = useState('')
  return (
    <>
      <p>Edit a title in place. Changes stay in this browser while offline.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const input = e.target.elements.title
          void db.tasks.put(task(input.value))
          input.value = ''
        }}
      >
        <input name="title" required placeholder="New task" />
        <button className="solid">Add task</button>
        <input placeholder="Filter visible tasks" onChange={(e) => search(e.target.value)} />
      </form>
      <div className="grid">
        {states.map((status) => (
          <Column key={status} status={status} filter={filter} />
        ))}
      </div>
    </>
  )
}
await seed(db)
createRoot(root).render(
  <StrictMode>
    <Board />
  </StrictMode>,
)
