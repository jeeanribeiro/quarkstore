import { mount } from 'svelte'
import Tasks from './Tasks.svelte'
import { root } from './model.js'
mount(Tasks, { target: root })
