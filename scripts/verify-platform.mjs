import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
const run = (name, ...args) => execFileSync(name, args, { stdio: 'inherit' })
if (process.argv.includes('--docker')) {
  if (process.env.GITHUB_ACTIONS === 'true' && process.platform === 'linux') {
    run('docker', 'build', '-f', 'packages/sync/Dockerfile', '-t', 'quark-sync', '.')
    run(
      'docker',
      'run',
      '-d',
      '--rm',
      '--name',
      'quark-sync',
      '-e',
      'QUARK_TOKEN=ci-local-only',
      '-p',
      '127.0.0.1:8787:8787',
      'quark-sync',
    )
    try {
      run(
        'curl',
        '--retry',
        '8',
        '--retry-all-errors',
        '--max-time',
        '5',
        '--retry-delay',
        '1',
        '-f',
        'http://127.0.0.1:8787/health',
      )
    } catch (error) {
      run('docker', 'logs', 'quark-sync')
      throw error
    } finally {
      run('docker', 'stop', 'quark-sync')
    }
  }
} else if (!existsSync('packages/wasm/dist/codec.wasm')) {
  if (process.env.GITHUB_ACTIONS === 'true') run('rustup', 'target', 'add', 'wasm32-unknown-unknown')
  run(process.execPath, 'scripts/build-wasm.mjs')
}
