export async function setupDexie(modules, compact) {
  const count = compact ? 48 : 384
  const update = compact ? 16 : 96
  const models = modules.map((m) => m.MessageModel)
  const rows = Array.from({ length: count }, (_, i) => ({
    id: 'message-' + String(i).padStart(5, '0'),
    role: i % 2 ? 'assistant' : 'user',
    createdAt: 10000 + i,
    updatedAt: 20000 + i,
    sessionId: 'thread-' + Math.floor(i / (count / 4)),
    topicId: 'topic-' + (i % 2),
    content: 'message ' + i + ' ' + 'z'.repeat(160),
    fromModel: 'test',
  }))
  function check(ok) {
    if (!ok) throw Error('Message data mismatch')
  }
  for (const m of modules) await m.browserDB.open()
  await modules[0].browserDB.messages.bulkPut(rows)
  const all = rows.map((r) => r.id)
  const subset = all.slice(0, update).reverse()
  const sparse = all.filter((_, i) => i % 4 === 0)
  let revision = 0
  const expected = new Map(rows.map((r) => [r.id, r]))
  function verify(data, ids) {
    check(
      data.length === ids.length &&
        data.every((r, i) => {
          const original = expected.get(ids[i])
          return (
            r.id === original.id &&
            r.content === original.content &&
            r.createdAt === original.createdAt &&
            (r.extra?.fromModel ?? r.fromModel) === original.fromModel
          )
        }),
    )
  }
  const batch = (ids) => ({
    run(i) {
      const content = 'edited ' + ++revision + ' ' + 'a'.repeat(160)
      for (const key of ids) expected.get(key).content = content
      return models[i].batchUpdate(ids, { content })
    },
    async verify(i, n) {
      check(n === ids.length)
      verify(await models[1 - i].queryAll(), all)
    },
  })
  for (const i of [0, 1]) {
    verify(await models[i].queryAll(), all)
    const test = batch(subset)
    await test.verify(i, await test.run(i))
  }
  return {
    batch: batch(subset),
    sparse: batch(sparse),
    thread: {
      run: (i) => models[i].query({ sessionId: 'thread-0', topicId: 'topic-1' }),
      verify: (i, list) =>
        verify(
          list,
          all.slice(0, count / 4).filter((_, k) => k % 2),
        ),
    },
    messages: {
      run: (i) => models[i].queryAll(),
      verify: (i, list) => verify(list, all),
    },
    topic: {
      run: (i) => models[i].queryByTopicId('topic-0'),
      verify: (i, list) =>
        verify(
          list,
          all.filter((_, k) => k % 2 === 0),
        ),
    },
  }
}
