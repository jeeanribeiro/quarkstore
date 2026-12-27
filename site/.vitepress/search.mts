import { version as dbVersion } from '../../packages/db/package.json'
import type { HeadConfig, PageData } from 'vitepress'

const site = 'https://jeanribeiro.dev/quarkstore/'
const repo = 'https://github.com/jeeanribeiro/quarkstore'
const info: Record<string, [string, string]> = {
  '': [
    'QuarkStore | Typed IndexedDB for JavaScript and TypeScript',
    'Build offline web apps with QuarkStore DB. Define typed tables, query indexes and observe committed changes. Try a real IndexedDB query in your browser.',
  ],
  db: [
    'Get started with QuarkStore DB',
    'Save a task and query it by status in a browser with @quarkstore/db. Copy the JavaScript or TypeScript example, then try React, Vue or Svelte.',
  ],
  'release-2-0': [
    `QuarkStore ${dbVersion} release notes and upgrade guide`,
    'Upgrade from QuarkStore 1.1.0. Check update callbacks and Sync tables, compare bundle sizes and plan a rollback for clients and the SQLite server.',
  ],
  'release-1-1': [
    'QuarkStore 1.1.0 release notes and upgrade guide',
    'Upgrade from QuarkStore 1.0. Try the IndexedDB index comparison, check skipped migrations and learn how to recover offline edits after a SQLite restore.',
  ],
  packages: [
    'Choose a package',
    'Choose a QuarkStore database or key-value package for localForage, idb-keyval, idb or Dexie. Check the default keys, stores and transaction behavior.',
  ],
  databases: [
    'idb and Dexie compatibility',
    'Compare QuarkStore adapters with idb 8 and Dexie 4. Review supported APIs, application tests, device checks, limitations and rollback steps.',
  ],
  guide: [
    'Key-value storage with quarkstore-idb',
    'Read and write string keys in IndexedDB with quarkstore-idb. Learn about structured cloning, independent writes, batching and closing stores.',
  ],
  api: [
    'Key-value API reference',
    'Look up quarkstore-idb methods, return values and error behavior for string keys, caches, change notifications and the localForage adapter.',
  ],
  examples: [
    'IndexedDB examples for web apps',
    'Read and write string keys with quarkstore-idb in React, Vue and Svelte. Learn when to open a store, handle asynchronous updates and close the connection.',
  ],
  migration: [
    'Migrate browser storage to QuarkStore',
    'Keep the localForage, idb-keyval, idb or Dexie API with an adapter, or copy IndexedDB records into a new QuarkStore DB schema and verify the result.',
  ],
  'db-benchmarks': [
    'IndexedDB benchmarks and bundle sizes',
    'Compare QuarkStore DB with Dexie and native IndexedDB across five browsers. Filter page and worker timings and inspect raw samples and regressions.',
  ],
  benchmarks: [
    'Key-value storage benchmarks',
    'Review measured key-value storage latency across Chromium, Firefox and WebKit. Compare transaction boundaries, median latency and p95.',
  ],
  lab: [
    'Storage and compression experiments',
    'Inspect historical IndexedDB and compression measurements, including LZ4, binary data, memory and end-to-end latency.',
  ],
  agents: [
    'Integrate with an agent',
    'Use QuarkStore with coding agents. Find a machine-readable package catalog, Markdown API references, migration guidance and verification steps.',
  ],
  answers: [
    'QuarkStore questions and answers',
    'Get direct answers about IndexedDB, offline operation, React, migration from Dexie or localForage, browser support, sync and bundle sizes.',
  ],
  'platform/db': [
    '@quarkstore/db API',
    'Define tables and indexes, include related rows, compute sums and groups, run atomic transactions, test in Node and migrate IndexedDB data in TypeScript.',
  ],
  'platform/reactive': [
    '@quarkstore/reactive API',
    'Keep lists, related rows and totals from IndexedDB up to date on screen. Learn what each change costs and when a result is read again.',
  ],
  'platform/react': [
    '@quarkstore/react hooks',
    'Use local IndexedDB queries, mutations and sync status in React 18 and React 19, including server rendering and hydration.',
  ],
  'platform/vue': [
    '@quarkstore/vue composables',
    'Connect QuarkStore DB to Vue 3 with typed refs, live queries, mutations and sync status.',
  ],
  'platform/svelte': [
    '@quarkstore/svelte stores',
    'Connect QuarkStore DB to Svelte 5 with readable stores, local mutations and sync status.',
  ],
  'platform/tanstack-db': [
    '@quarkstore/tanstack-db collections',
    'Use IndexedDB tables as TanStack DB collections. Live queries read only the rows they need through indexes and follow the changes of other tabs.',
  ],
  'platform/wasm': [
    '@quarkstore/wasm compression',
    'Compress binary exports with an optional Rust and WebAssembly LZ4 codec. Reuse workers, bound output sizes and verify framed backups.',
  ],
  'platform/sync': [
    '@quarkstore/sync client and server',
    'Sync offline edits with your Postgres tables or a SQLite file. Decide who reads and writes each row, resolve conflicts and transfer attachments.',
  ],
  'platform/devtools': [
    '@quarkstore/devtools inspector',
    'Inspect IndexedDB tables, query plans, transaction timings and sync diagnostics in a development build.',
  ],
}
const route = (page: PageData) => page.relativePath.replace(/index\.md$/, '').replace(/\.md$/, '')
export function describe(page: PageData) {
  if (page.isNotFound) return
  const entry = info[route(page)]
  if (!entry) return
  const [title, description] = entry
  page.title = title
  page.description = description
}
export function searchHead({ pageData: p }: { pageData: PageData }): HeadConfig[] {
  if (p.isNotFound) return [['meta', { name: 'robots', content: 'noindex' }]]
  const path = route(p),
    url = site + path
  const title = path ? p.title + ' | QuarkStore' : p.title
  const image = site + 'quarkstore-social.png'
  const project = {
    '@type': 'SoftwareSourceCode',
    '@id': site + '#project',
    name: 'QuarkStore',
    url: site,
    codeRepository: repo,
    programmingLanguage: ['TypeScript', 'JavaScript', 'Rust'],
    description: info[''][1],
    version: dbVersion,
    image,
    sameAs: ['https://www.npmjs.com/package/@quarkstore/db', repo],
  }
  const data = path
    ? {
        '@type': 'TechArticle',
        headline: p.title,
        description: p.description,
        url,
        image,
        mainEntityOfPage: url,
        inLanguage: 'en-US',
        about: { '@id': site + '#project' },
        author: { '@type': 'Organization', name: 'QuarkStore contributors', url: repo },
      }
    : {
        '@type': 'WebSite',
        name: 'QuarkStore',
        url: site,
        inLanguage: 'en-US',
        about: { '@id': site + '#project' },
      }
  return [
    ['link', { rel: 'canonical', href: url }],
    ['meta', { property: 'og:url', content: url }],
    ['meta', { property: 'og:site_name', content: 'QuarkStore' }],
    ['meta', { property: 'og:title', content: title }],
    ['meta', { property: 'og:description', content: p.description }],
    ['meta', { property: 'og:type', content: path ? 'article' : 'website' }],
    ['meta', { property: 'og:image', content: image }],
    [
      'meta',
      {
        property: 'og:image:alt',
        content: 'QuarkStore, a typed IndexedDB database for offline web applications',
      },
    ],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    [
      'script',
      { type: 'application/ld+json' },
      JSON.stringify({ '@context': 'https://schema.org', '@graph': [project, data] }).replaceAll(
        '<',
        '\\u003c',
      ),
    ],
  ]
}
