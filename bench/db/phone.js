import {database,table} from '@quarkstore/db'
import {backup,restore,importStore} from '@quarkstore/db/migrate'
import {live} from '@quarkstore/reactive'
import {createSync} from '@quarkstore/sync'
import {createWorkerCodec} from '@quarkstore/wasm'
import {createFramedCodec} from '@quarkstore/wasm/frames'
const info=await (await fetch('info')).json()
const id=Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-')
const make=suffix=>database('qs-phone-'+id+suffix,{version:1,tables:{items:table().primaryKey('id').index('status').index(['status','n'])}})
const db=make('main'),copy=make('copy'),other=make('import'),remote=make('remote')
const log=document.querySelector('pre'),results=[],times={}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
function check(name,ok){
 if(!ok)throw Error(name)
 results.push(name);log.textContent+='\n✓ '+name
}
async function report(error){
 const result={id,hash:info.hash,results,times,error,ua:navigator.userAgent}
 await fetch('report',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(result)})
}
const codec=createWorkerCodec(),frames=createFramedCodec(codec,{blockSize:32768})
let offline=true
const config={endpoint:new URL('./sync',location.href).href,workspace:'demo',token:()=>info.token,tables:['items'],automatic:false,fetch:(...a)=>offline?Promise.reject(Error('Offline')):fetch(...a)}
const sync=createSync(remote,config)
async function test(){
 const rows=Array.from({length:150},(_,n)=>({id:String(n),status:'open',n}))
 let t=performance.now()
 await db.items.bulkPut(rows)
 times.write150=performance.now()-t
 t=performance.now()
 const query=db.items.where({status:'open'}).orderBy('n','desc').limit(50)
 const page=await query.page()
 times.page50=performance.now()-t
 check('Indexed page',page.rows[0].n===149&&(await query.page(page.cursor)).rows[0].n===99)
 db.close()
 check('Reopen',await db.items.count()===150)
 const seen=[],sub=live(query).subscribe(data=>seen.push([data.length,data[0]?.n]))
 for(let i=0;i<100&&!seen.length;i++)await sleep(25)
 const worker=new Worker('./write.js')
 await new Promise((resolve,reject)=>{worker.onerror=reject;worker.onmessage=e=>e.data==='ok'?resolve():reject(Error(e.data));worker.postMessage(db.name)})
 worker.terminate()
 check('Worker commit',(await db.items.get('149')).status==='done')
 for(let i=0;i<150&&seen.length<2;i++)await sleep(25)
 sub.unsubscribe()
 check('Reactive top 50',seen.length>=2&&seen.every(([n])=>n===50)&&seen.at(-1)[1]===148)
 const result=await importStore({database:db.name,store:'items'},other.items,{map:v=>v,chunkSize:50})
 check('Migration',result.verified&&result.count===150)
 await restore(copy,backup(db,{codec:frames,chunkSize:50}),frames)
 check('Worker compression and restore',await copy.items.count()===150)
 const row={id,n:1,status:'open'}
 await remote.items.put(row)
 try{await sync.start()}catch{}
 check('Network loss and durable outbox',(await sync.stats()).pending===1)
 offline=false
 await sync.flush()
 check('Reconnect',(await sync.stats()).pending===0)
 const bytes=new Uint8Array(150000).fill(37)
 const file=await sync.upload(bytes,frames)
 await remote.items.put({...row,file})
 await sync.flush()
 check('Verified attachment',(await sync.download(file,frames)).every(v=>v===37))
 await report()
 document.querySelector('h1').textContent='Waiting for another device'
 for(let i=0;i<480;i++){
   await sync.flush()
   const peer=(await remote.items.toArray()).find(r=>r.id!==id&&r.file)
   if(peer){
     check('Shared workspace and peer file',(await sync.download(peer.file,frames)).length===bytes.length)
     await report()
     document.querySelector('h1').textContent='All checks passed'
     return
   }
   await sleep(2500)
 }
}
try{await test()}catch(error){
 document.querySelector('h1').textContent='Test interrupted'
 log.textContent+='\n'+String(error)
 await report(String(error))
}finally{
 sync.dispose();codec.close()
 for(const store of [db,copy,other,remote]){store.close();indexedDB.deleteDatabase(store.name)}
}
