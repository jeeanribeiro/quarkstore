export async function compareOpens(urls, notify) {
  const samples = []
  const flip = crypto.getRandomValues(new Uint8Array(1))[0] & 1
  for (let i = 0; i < urls.length; i++) {
    const engine = (i % 4 === 0 || i % 4 === 3 ? 0 : 1) ^ flip ? 'native' : 'quark'
    const url = new URL(urls[i])
    const result = await new Promise((resolve, reject) => {
      const frame = document.createElement('iframe')
      frame.setAttribute('aria-hidden', 'true')
      frame.tabIndex = -1
      frame.style.cssText = 'position:absolute;width:1px;height:1px;border:0'
      const end = (callback, value) => {
        clearTimeout(timer)
        window.removeEventListener('message', receive)
        frame.remove()
        callback(value)
      }
      const receive = (event) => {
        if (event.origin !== url.origin || event.source !== frame.contentWindow) return
        if (event.data?.engine !== engine) end(reject, Error(event.data?.error || 'Invalid cold probe'))
        else end(resolve, event.data)
      }
      const timer = setTimeout(
        () => end(reject, Error('Cold comparison timed out at frame ' + (i + 1) + ' (' + engine + ')')),
        30000,
      )
      window.addEventListener('message', receive)
      frame.referrerPolicy = 'origin'
      frame.src = url.href + '#' + engine + ':' + location.port
      document.body.append(frame)
    })
    samples.push(result)
    notify?.(result)
  }
  return samples
}
