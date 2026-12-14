import { defineConfig } from 'vitepress'
const base = process.env.QUARKSTORE_BASE || '/'
function links(pt: boolean) {
  const url = pt ? '/pt/' : '/'
  const guide = { text: pt ? 'Introdução' : 'Get started', link: url + 'guide' }
  const api = { text: 'API', link: url + 'api' }
  const migration = { text: pt ? 'Migração' : 'Migration', link: url + 'migration' }
  const examples = { text: pt ? 'Exemplos' : 'Examples', link: url + 'examples' }
  const perf = { text: 'Benchmarks', link: url + 'benchmarks' }
  const lab = { text: pt ? 'Laboratório' : 'Lab', link: url + 'lab' }
  return {
    nav: [{ text: pt ? 'Guia' : 'Guide', link: guide.link }, api, migration, perf, lab],
    sidebar: [
      {
        text: pt ? 'Documentação' : 'Documentation',
        items: [guide, api, migration, examples, perf, lab],
      },
    ],
    outline: { label: pt ? 'Nesta página' : 'On this page', level: [2, 3] as [number, number] },
    docFooter: pt ? { prev: 'Anterior', next: 'Próximo' } : undefined,
  }
}
export default defineConfig({
  base,
  title: 'QuarkStore',
  description: 'A small, typed IndexedDB library with opt-in atomic batches.',
  appearance: 'dark',
  lastUpdated: false,
  head: [
    ['link', { rel: 'icon', href: base + 'mark.svg' }],
    ['meta', { name: 'theme-color', content: '#080d16' }],
  ],
  locales: {
    root: { label: 'English', lang: 'en-US', themeConfig: links(false) },
    pt: {
      label: 'Português',
      lang: 'pt-BR',
      themeConfig: links(true),
      description: 'Biblioteca TypeScript leve para IndexedDB com lotes atômicos opcionais.',
    },
  },
  themeConfig: {
    logo: '/mark.svg',
    socialLinks: [{ icon: 'github', link: 'https://github.com/jeeanribeiro/quarkstore' }],
    footer: {
      message: `QuarkStore · MIT · 1.0.0-rc.4 · <a href="${base}third-party.txt">Licenses</a>`,
      copyright: '© 2026 QuarkStore contributors',
    },
  },
  vite: { ssr: { noExternal: ['quarkstore-idb'] } },
})
