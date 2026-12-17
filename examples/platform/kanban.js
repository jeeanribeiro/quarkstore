import { workspace, seed } from './model.js'

// This small module can execute while the browser is still loading React.
// Share both the connection and the first data load with the view.
export const db = workspace('kanban')
export const ready = seed(db)
// The view awaits the original promise and surfaces errors when it loads.
ready.catch(() => {})
