import { defineConfig } from 'vitepress'

const base = process.env.QUARKSTORE_BASE || '/'
const website = 'https://jeanribeiro.dev/quarkstore/'
const guide = { text: 'Get started', link: '/guide' }
const databases = { text: 'Database previews', link: '/databases' }
const packages = { text: 'Packages', link: '/packages' }
const api = { text: 'API', link: '/api' }
const migration = { text: 'Migration', link: '/migration' }
const examples = { text: 'Examples', link: '/examples' }
const benchmarks = { text: 'Benchmarks', link: '/benchmarks' }
const lab = { text: 'Lab', link: '/lab' }

export default defineConfig({
  base,
  lang: 'en-US',
  title: 'QuarkStore',
  description: 'A small, typed IndexedDB library with opt-in atomic batches.',
  appearance: 'dark',
  lastUpdated: false,
  head: [
    ['link', { rel: 'icon', href: base + 'mark.svg' }],
    ['meta', { name: 'theme-color', content: '#080d16' }],
    // Forward old GitHub Pages bookmarks, including the former locale, to the project site.
    [
      'script',
      {},
      `if (location.hostname === 'jeeanribeiro.github.io' && location.pathname.startsWith('/quarkstore/')) {
      const parts = location.pathname.slice('/quarkstore/'.length).split('/')
      if (parts[0] === 'pt') parts.shift()
      location.replace('${website}' + parts.join('/') + location.search + location.hash)
    }`,
    ],
  ],
  transformHead({ pageData }) {
    if (pageData.isNotFound) return []
    const path = pageData.relativePath.replace(/index\.md$/, '').replace(/\.md$/, '')
    return [['link', { rel: 'canonical', href: website + path }]]
  },
  themeConfig: {
    nav: [{ text: 'Guide', link: guide.link }, packages, api, migration, benchmarks, lab],
    sidebar: [
      { text: 'QuarkStore DB', items: [
        {text:'Get started',link:'/db'},
        {text:'DB performance',link:'/db-benchmarks'},
        ...['db','reactive','react','vue','svelte','wasm','sync','devtools'].map(id=>({text:'@quarkstore/'+id,link:'/platform/'+id}))
      ] },
      { text: 'Documentation', items: [guide, packages, databases, api, migration, examples, benchmarks, lab] },
    ],
    outline: { label: 'On this page', level: [2, 3] },
    logo: '/mark.svg',
    socialLinks: [{ icon: 'github', link: 'https://github.com/jeeanribeiro/quarkstore' }],
    footer: {
      message: `QuarkStore · MIT · 1.0.0-rc.4 · <a href="${base}third-party.txt">Licenses</a>`,
      copyright: '© 2026 QuarkStore contributors',
    },
  },
  vite: { ssr: { noExternal: ['quarkstore-idb'] } },
})
