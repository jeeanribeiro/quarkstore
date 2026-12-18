#!/usr/bin/env node
import { createSyncServer, demoCredentials, restoreBackup } from './server.js'
const {
  HOST = '127.0.0.1',
  PORT = '8787',
  QUARK_DB = 'quark.sqlite',
  QUARK_CORS,
  QUARK_TOKEN,
  QUARK_WORKSPACE = 'demo',
} = process.env
if (process.argv[2] === 'restore') {
  restoreBackup(process.argv[3], QUARK_DB)
} else {
  const demo = demoCredentials(QUARK_WORKSPACE)
  if (!QUARK_TOKEN && HOST !== '127.0.0.1')
    throw Error('Set QUARK_TOKEN before binding a network interface')
  const service = createSyncServer({
    file: QUARK_DB,
    cors: QUARK_CORS?.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    authorize: QUARK_TOKEN
      ? (token, space) =>
          token === QUARK_TOKEN && space === QUARK_WORKSPACE
            ? { id: 'owner', role: 'owner' }
            : undefined
      : demo.authorize,
  })
  if (process.argv[2] === 'backup') {
    service.backup(process.argv[3])
    await service.close()
  } else {
    console.log('QuarkStore Sync listening at', await service.listen(Number(PORT), HOST))
    if (!QUARK_TOKEN) console.log('Temporary loopback demo token (one hour)', demo.token)
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void service.close())
  }
}
