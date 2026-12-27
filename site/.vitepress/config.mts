import { version as dbVersion } from '../../packages/db/package.json'
import { defineConfig } from 'vitepress'
import { describe, searchHead } from './search.mts'

const base = process.env.QUARKSTORE_BASE || '/'
const website = 'https://jeanribeiro.dev/quarkstore/'
const guide = { text: 'Key-value guide', link: '/guide' }
const databases = { text: 'idb and Dexie', link: '/databases' }
const packages = { text: 'Packages', link: '/packages' }
const api = { text: 'Key-value API', link: '/api' }
const migration = { text: 'Migration', link: '/migration' }
const examples = { text: 'Examples', link: '/examples' }
const benchmarks = { text: 'Key-value benchmarks', link: '/benchmarks' }
const lab = { text: 'Archived experiments', link: '/lab' }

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
  cleanUrls: true,
  markdown: {
    config(md) {
      // The upgrade guide links to the source README on GitHub and its included page here.
      const normalize = md.normalizeLink
      md.normalizeLink = (url) =>
        normalize(url.replace(/^\.\.\/packages\/sync\/README\.md(?=#|$)/, './platform/sync.md'))
    },
  },
  transformPageData: describe,
  transformHead: searchHead,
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
          { text: 'What’s new in ' + dbVersion, link: '/release-2-0' },
          { text: 'What’s new in 1.1.0', link: '/release-1-1' },
          { text: 'Questions and answers', link: '/answers' },
          { text: 'DB performance', link: '/db-benchmarks' },
          ...[
            'db',
            'reactive',
            'react',
            'vue',
            'svelte',
            'tanstack-db',
            'wasm',
            'sync',
            'devtools',
          ].map((id) => ({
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
      message: `<a href="${base}release-2-0">QuarkStore ${dbVersion}</a> · <a href="${base}agents">Agent resources</a> · <a href="${base}third-party.txt">Licenses</a>`,
      copyright: '© 2026 QuarkStore contributors',
    },
  },
  vite: { ssr: { noExternal: ['quarkstore-idb'] } },
})
