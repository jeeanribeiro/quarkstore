import { fileURLToPath } from 'node:url'

// Packages import each other by name. Test their sources together instead of an earlier build.
export const sources = [
  {
    find: /^@quarkstore\/(db|reactive|react|vue|svelte|sync|devtools|tanstack-db)$/,
    replacement: fileURLToPath(new URL('./packages/', import.meta.url)) + '$1/src/index.ts',
  },
]
