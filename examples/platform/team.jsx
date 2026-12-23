import React, { StrictMode, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { database, table, include, one, many, summarize } from '@quarkstore/db'
import { useLive, useQuery } from '@quarkstore/react'
import { root, showError } from './model.js'

const TASKS = 5000,
  states = ['Open', 'Doing', 'Done']
const db = database('quark-demo-team', {
  version: 1,
  tables: {
    people: table().primaryKey('id'),
    tasks: table().primaryKey('id').index(['status', 'updated']),
    comments: table().primaryKey('id').index(['task', 'at']),
  },
})
const totals = summarize(db.tasks, { tasks: 'count', hours: { sum: 'hours' } }, { by: 'status' })
const board = (status, text) =>
  include(
    db.tasks
      .where({ status })
      .orderBy('updated', 'desc')
      .limit(20)
      .filter((task, text) => task.title.toLowerCase().includes(text), text.toLowerCase()),
    {
      person: one(db.people, 'owner'),
      latest: many(db.comments.orderBy('at', 'desc').limit(1), 'task'),
      talk: many(summarize(db.comments, { comments: 'count' }), 'task'),
    },
  )

// Synthetic rows, written once in batches so that the page stays responsive.
async function seed(progress) {
  if ((await db.tasks.count()) >= TASKS) return
  const names = ['Ana', 'Bruno', 'Chloe', 'Diego', 'Elif', 'Femi', 'Grace', 'Hiro'],
    verbs = ['Review', 'Draft', 'Test', 'Ship', 'Measure', 'Translate'],
    things = ['the invoice', 'the landing page', 'the import', 'the report', 'the onboarding']
  await db.people.bulkPut(names.map((name, i) => ({ id: i, name })))
  for (let first = 0; first < TASKS; first += 500) {
    const ids = Array.from({ length: 500 }, (_, i) => first + i)
    await db.comments.bulkPut(
      ids.flatMap((id) =>
        ['Started on this.', 'Ready for a look.'].map((text, i) => ({
          id: id + '-' + i,
          task: id,
          at: id * 2 + i,
          text,
        })),
      ),
    )
    await db.tasks.bulkPut(
      ids.map((id) => ({
        id,
        title: verbs[id % 6] + ' ' + things[id % 5] + ' #' + id,
        status: states[id % 3],
        owner: (id * 3) % 8,
        hours: (id % 7) + 1,
        updated: id,
      })),
    )
    progress(first + 500)
  }
}
function Card({ task, act }) {
  const { id, person, latest, talk } = task,
    next = states[(states.indexOf(task.status) + 1) % 3]
  return (
    <article>
      <strong>{task.title}</strong>
      <p>
        {task.hours} h · {talk.comments} comments · {latest[0]?.text}
      </p>
      <input
        aria-label="Owner"
        key={person?.name}
        defaultValue={person?.name}
        onBlur={(e) => {
          const name = e.target.value.trim()
          if (name && name !== person?.name) act(() => db.people.put({ id: task.owner, name }))
        }}
      />
      <button
        onClick={() => act(() => db.tasks.update(id, (row) => ({ ...row, hours: row.hours + 1 })))}
      >
        Add 1 h
      </button>
      <button
        onClick={() =>
          act(() =>
            db.comments.put({ id: crypto.randomUUID(), task: id, at: Date.now(), text: 'Looks good.' }),
          )
        }
      >
        Comment
      </button>
      <button onClick={() => act(() => db.tasks.update(id, { status: next, updated: Date.now() }))}>
        Move to {next} →
      </button>
    </article>
  )
}
function Team() {
  const [status, show] = useState('Open'),
    [text, search] = useState(''),
    [took, measured] = useState()
  const list = useQuery(board(status, text)),
    sums = useLive(totals),
    begun = useRef()
  const act = (work) => {
    begun.current = performance.now()
    work().catch(showError)
  }
  // React has updated the page by the time a layout effect runs.
  useLayoutEffect(() => {
    if (begun.current) measured(performance.now() - begun.current)
    begun.current = undefined
  }, [list.data, sums.data])
  return (
    <>
      <p>
        {TASKS.toLocaleString('en')} tasks and their comments are on disk. The page keeps the 20 that
        you see. Change one and the list, the names and the totals follow, also in{' '}
        <a href="team.html" target="_blank" rel="noopener">
          a second tab
        </a>
        .
      </p>
      <p>
        {states.map((name) => {
          const sum = sums.data?.find((group) => group.status === name)
          return (
            <button
              key={name}
              className={name === status ? 'solid' : ''}
              aria-pressed={name === status}
              onClick={() => show(name)}
            >
              {name} · {(sum?.tasks ?? 0).toLocaleString('en')} tasks ·{' '}
              {(sum?.hours ?? 0).toLocaleString('en')} h
            </button>
          )
        })}
        <input type="search" placeholder="Search all titles" onChange={(e) => search(e.target.value)} />
      </p>
      <output>
        {took === undefined
          ? 'Change a card to time the update.'
          : 'The last change was on the page after ' + took.toFixed(1) + ' ms. A frame lasts 16.7 ms.'}
      </output>
      {(list.error || sums.error) && <p role="alert">{String(list.error || sums.error)}</p>}
      <div className="grid">
        {list.data.map((task) => (
          <Card key={task.id} task={task} act={act} />
        ))}
      </div>
    </>
  )
}
const app = createRoot(root)
app.render(<p>Preparing the tasks…</p>)
await seed((count) => app.render(<p>Preparing the tasks… {Math.round((count / TASKS) * 100)}%</p>))
app.render(
  <StrictMode>
    <Team />
  </StrictMode>,
)
