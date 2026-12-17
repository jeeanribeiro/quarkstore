import { run } from './open-trial.js'

const [source, port] = location.hash.slice(1).split(':')
const target = 'http://' + location.hostname + ':' + Number(port)
run(source).then(
  (result) => parent.postMessage(result, target),
  (err) => parent.postMessage({ error: String(err) }, target),
)
