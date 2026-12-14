<script setup>
import { ref, onMounted, onUnmounted } from 'vue'
const canvas = ref()
let stop
onMounted(() => {
  const el = canvas.value,
    ctx = el.getContext('2d')
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  let seed = 337
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const tau = Math.PI * 2
  const points = Array.from({ length: 4000 }, (_, i) => {
    const side = i % 3,
      theta = rand() * tau,
      spread = rand() + rand() + rand() - 1.5
    return {
      side,
      theta,
      r: 184 + spread * 40 + Math.sin(theta * 3) * 9,
      h: spread * 23,
      alpha: rand() * 0.82 + 0.12,
      size: rand() ** 5 * 1.6 + 0.55,
    }
  })
  let frame,
    last = -100,
    visible = true,
    time = 0
  function xy(theta, r, h, side) {
    const a = (side * Math.PI) / 3 - 0.45
    const x = r * Math.cos(theta),
      y = r * 0.42 * Math.sin(theta) + h
    return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]
  }
  function glow(x, y, r, color) {
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, r)
    gradient.addColorStop(0, color)
    gradient.addColorStop(1, color.slice(0, 7) + '00')
    ctx.fillStyle = gradient
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r)
  }
  function draw() {
    const w = el.width
    ctx.setTransform(w / 500, 0, 0, w / 500, w / 2, w / 2)
    ctx.clearRect(-250, -250, 500, 500)
    const dark = document.documentElement.classList.contains('dark')
    const colors = dark ? ['#4ceac7', '#6ba1fc', '#9d83ff'] : ['#008965', '#1d69d7', '#6442c4']
    ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over'
    for (const p of points) {
      const angle = p.theta + time * (p.side === 1 ? -0.41 : 0.34)
      const [x, y] = xy(angle, p.r, p.h, p.side)
      ctx.globalAlpha = p.alpha * (0.72 + 0.28 * Math.sin(angle * 2))
      ctx.fillStyle = colors[p.side]
      ctx.fillRect(x, y, p.size, p.size)
    }
    ctx.globalAlpha = 1
    colors.forEach((color, i) => {
      const a = (i * Math.PI) / 3 - 0.45
      ctx.beginPath()
      ctx.ellipse(0, 0, 184, 184 * 0.42, a, 0, tau)
      ctx.lineWidth = 0.9
      ctx.strokeStyle = color + '99'
      ctx.stroke()
      const [x, y] = xy(i * 2 + time * (i === 1 ? -0.41 : 0.34) + 0.32, 184, 0, i)
      glow(x, y, 30, dark ? color : color + '66')
      glow(x, y, 10, '#ffffff')
      ctx.fillStyle = dark ? 'white' : color
      ctx.beginPath()
      ctx.arc(x, y, 4, 0, tau)
      ctx.fill()
    })
    glow(0, 0, 92, '#226b9340')
    glow(0, 0, 60, '#4af0d568')
    glow(0, 0, 27, '#8cfff2')
    glow(0, 0, 17, '#ffffff')
    ctx.beginPath()
    ctx.arc(0, 0, 9, 0, tau)
    ctx.fillStyle = dark ? 'white' : '#14988d'
    ctx.fill()
  }
  function animate(t) {
    if (!visible || motion.matches) return
    if (t - last > 32) {
      last = t
      time = t / 1000
      draw()
    }
    frame = requestAnimationFrame(animate)
  }
  function refresh() {
    cancelAnimationFrame(frame)
    el.width = el.height = Math.min(1300, el.clientWidth * (window.devicePixelRatio || 1))
    draw()
    if (visible && !motion.matches) frame = requestAnimationFrame(animate)
  }
  const observer = new IntersectionObserver((e) => {
    visible = e[0].isIntersecting
    refresh()
  })
  observer.observe(el)
  const theme = new MutationObserver(refresh)
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  window.addEventListener('resize', refresh)
  motion.addEventListener('change', refresh)
  refresh()
  stop = () => {
    observer.disconnect()
    theme.disconnect()
    cancelAnimationFrame(frame)
    window.removeEventListener('resize', refresh)
    motion.removeEventListener('change', refresh)
  }
})
onUnmounted(() => stop?.())
</script>
<template><canvas aria-hidden="true" ref="canvas" class="orbit" /></template>
