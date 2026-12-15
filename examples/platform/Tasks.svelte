<script>
 import {onMount} from 'svelte'
 import {workspace,task} from './model.js'
 import {createQuery,createMutation,createSyncStatus} from '@quarkstore/svelte'
 import {createSync} from '@quarkstore/sync'
 import {readable} from 'svelte/store'
 const db=workspace('tasks')
 const local=window.demoToken
 let connected=$state(true),title=$state(''),conflicts=$state.raw([]),error=$state('')
 const sync=local?createSync(db,{endpoint:'./api',workspace:'demo',token:()=>local,tables:['tasks'],fetch:(...args)=>connected?fetch(...args):Promise.reject(Error('Disconnected'))}):null
 const rows=createQuery(db.tasks.orderBy('id').limit(100))
 const add=createMutation(title=>db.tasks.put(task(title)))
 const status=sync?createSyncStatus(sync):readable({state:'Local only',pending:0})
 async function reconnect(){
   try{await sync.start();conflicts=await sync.conflicts();error=''}catch(e){error=String(e)}
 }
 onMount(()=>{
   if(!sync)return
   const stop=sync.subscribe(async state=>{if(state.state==='ready')conflicts=await sync.conflicts()})
   sync.start().catch(e=>error=String(e))
   return ()=>{stop();sync.dispose()}
 })
</script>
<p>{local?'Open a second browser profile to edit concurrently.':'Local storage only. Run npm run examples for real SQLite synchronization.'}</p>
<section><strong>{$status.state} · {$status.pending} pending</strong>
{#if sync}<button onclick={()=>{connected=!connected;if(connected)reconnect();else sync.stop()}}>{connected?'Disconnect':'Reconnect'}</button><button onclick={reconnect}>Sync now</button>{/if}
<p>{error}</p>
<form onsubmit={async e=>{e.preventDefault();await add.mutate(title);title=''}}><input required placeholder="New task" bind:value={title}/><button class="solid">Add task</button></form>
{#each conflicts as c}
 <article>Choose a version for {c.fields.join(', ')}
 <button onclick={async()=>{await sync.resolve(c,'local');await reconnect()}}>Local · {c.local?.title??'Deleted'}</button>
 <button onclick={async()=>{await sync.resolve(c,'remote');await reconnect()}}>Remote · {c.remote.value?.title??'Deleted'}</button>
 <button onclick={async()=>{const title=prompt('Merged title');if(title){await sync.resolve(c,{...(c.local??c.remote.value),title});await reconnect()}}}>Combine</button></article>
{/each}
{#each $rows.data as row (row.id)}
 <article><input aria-label="Task title" value={row.title} onchange={e=>db.tasks.put({...row,title:e.currentTarget.value})}/>
 <button onclick={()=>db.tasks.update(row.id,x=>({...x,status:x.status==='Done'?'Open':'Done'}))}>{row.status}</button>
 <button onclick={()=>db.tasks.delete(row.id)}>Delete</button></article>
{/each}</section>
