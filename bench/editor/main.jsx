import React from 'react'
import { createRoot } from 'react-dom/client'
import { Tldraw } from 'tldraw'

const root = document.createElement('div')
root.style.cssText = 'position:fixed;inset:0'
document.body.appendChild(root)
const start = performance.now()
createRoot(root).render(
  <Tldraw
    persistenceKey="benchmark"
    onMount={(editor) => {
      window.mounted = performance.now() - start
      window.editor = editor
    }}
  />,
)
