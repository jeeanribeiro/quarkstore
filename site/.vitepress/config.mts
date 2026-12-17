import { defineConfig } from 'vitepress'

const base = process.env.QUARKSTORE_BASE || '/'
const website = 'https://jeanribeiro.dev/quarkstore/'
const guide = { text: 'Key-value guide', link: '/guide' }
const databases = { text: 'idb and Dexie', link: '/databases' }
const packages = { text: 'Packages', link: '/packages' }
const api = { text: 'Key-value API', link: '/api' }
const migration = { text: 'Migration', link: '/migration' }
const examples = { text: 'Examples', link: '/examples' }
const benchmarks = { text: 'Key-value results', link: '/benchmarks' }
const lab = { text: 'Lab', link: '/lab' }

export default defineConfig({
  base,
  lang: 'en-US',
  title: 'QuarkStore',
  description:
    'Typed IndexedDB for JavaScript and TypeScript. Query local data, subscribe to committed changes and sync offline edits.',
  appearance: 'dark',
  lastUpdated: false,
  sitemap: {
    hostname: website,
    transformItems(items) {
      return items.map((item) => ({ ...item, url: item.url.replace(/(index)?\.html$/, '') }))
    },
  },
  head: [
    ['link', { rel: 'icon', href: base + 'mark.svg' }],
    [
      'link',
      {
        rel: 'alternate',
        type: 'text/plain',
        title: 'Documentation for agents',
        href: base + 'llms.txt',
      },
    ],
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
    return [
      ['link', { rel: 'canonical', href: website + path }],
      ['meta', { property: 'og:url', content: website + path }],
      [
        'meta',
        {
          property: 'og:title',
          content: path ? pageData.title + ' | QuarkStore' : 'QuarkStore · Typed IndexedDB',
        },
      ],
      [
        'meta',
        {
          property: 'og:description',
          content:
            pageData.description ||
            'A local database for JavaScript and TypeScript with zero runtime dependencies.',
        },
      ],
      ['meta', { property: 'og:type', content: 'website' }],
    ]
  },
  themeConfig: {
    search: { provider: 'local' },
    nav: [
      { text: 'Docs', link: '/db' },
      packages,
      migration,
      { text: 'Performance', link: '/db-benchmarks' },
      { text: 'Agents', link: '/agents' },
    ],
    editLink: {
      pattern: ({ filePath }) =>
        'https://github.com/jeeanribeiro/quarkstore/edit/main/' +
        (filePath.startsWith('platform/')
          ? 'packages/' + filePath.slice(9, -3) + '/README.md'
          : 'site/' + filePath),
    },
    sidebar: [
      {
        text: 'QuarkStore DB',
        items: [
          { text: 'Get started', link: '/db' },
          { text: 'DB performance', link: '/db-benchmarks' },
          ...['db', 'reactive', 'react', 'vue', 'svelte', 'wasm', 'sync', 'devtools'].map((id) => ({
            text: '@quarkstore/' + id,
            link: '/platform/' + id,
          })),
        ],
      },
      {
        text: 'Integrate',
        items: [packages, migration, databases, { text: 'For agents', link: '/agents' }],
      },
      { text: 'Key-value storage', items: [guide, api, examples, benchmarks, lab] },
    ],
    outline: { label: 'On this page', level: [2, 3] },
    logo: '/mark.svg',
    socialLinks: [{ icon: 'github', link: 'https://github.com/jeeanribeiro/quarkstore' }],
    footer: {
      message: `QuarkStore 1.0.0 · <a href="${base}agents.html">Agent resources</a> · <a href="${base}third-party.txt">Licenses</a>`,
      copyright: '© 2026 QuarkStore contributors',
    },
  },
  vite: { ssr: { noExternal: ['quarkstore-idb'] } },
})
