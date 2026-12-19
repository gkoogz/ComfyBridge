'use strict';
// Only the direct Android For You feed uses this reserve. The PC and subfeeds
// keep their own cursors. Persistence is scoped to both the pairing and account.
const PhoneFeed=(()=>{
 const TARGET=200,LOW=150,PREVIEWS=25,DECODE=10,PAGE=12,SPARES=384;
 const cacheName='comfybridge-phone-feed-v1';
 const writes=new Map();
 class Reserve{
  constructor(key,artists){
   this.key=key;this.artists=artists;this.ready=[];this.held=[];this.filling=true;
   this.cursor='';this.dry=0;this.retry=0;this.loading=null;
  }
  async restore(){
   try{
    await writes.get(this.key);
    const cache=await caches.open(cacheName),response=await cache.match(this.key);
    if(!response)return;
    const saved=await response.json();
    if(saved.key!==this.key||!Array.isArray(saved.items))return;
    this.ready=saved.items.slice(0,TARGET+SPARES+PREVIEWS);
    this.filling=saved.filling!==false;
   }catch{/* A missing or evicted reserve can always be rebuilt. */}
  }
  save(unseen){
   // Snapshot plain metadata only. Keep recently handed-off, unviewed posts
   // recoverable even if the app exits before the next scroll or exposure.
   const value={key:this.key,filling:this.filling,items:[...unseen,...this.ready,...this.held]};
   const write=(writes.get(this.key)||Promise.resolve()).then(async()=>{
    const cache=await caches.open(cacheName);
    await cache.put(this.key,new Response(JSON.stringify(value),{headers:{'Content-Type':'application/json'}}));
   }).catch(()=>{}).finally(()=>{if(writes.get(this.key)===write)writes.delete(this.key);});
   writes.set(this.key,write);
   return write;
  }
  // Rebuild only when data changes, never for every scroll event. Artist
  // collisions stay in a bounded spillover list instead of consuming a slot.
  update(before,incoming,eligible,now=Date.now()){
   const ids=new Set(before.map(i=>i.id)),recent=before.slice(-9).map(this.artists);
   const batch=incoming.map(item=>({...item,reserveUntil:now+(7+7*Math.random())*86400000}));
   const keep=this.filling?PREVIEWS:TARGET;
   const pool=[...this.ready.slice(0,keep),...batch,...this.ready.slice(keep),...this.held];
   const waiting=[];
   for(const item of pool){
    if(!item?.id||!(item.reserveUntil>now)||ids.has(item.id)||!eligible(item))continue;
    ids.add(item.id);waiting.push({item,keys:this.artists(item)});
   }
   this.ready=[];
   while(waiting.length&&this.ready.length<TARGET){
    const index=waiting.findIndex(({keys})=>!recent.some(prev=>keys.some(k=>prev.includes(k))));
    if(index<0)break;
    const [{item,keys}]=waiting.splice(index,1);
    this.ready.push(item);recent.push(keys);if(recent.length>9)recent.shift();
   }
   this.held=waiting.slice(0,SPARES).map(r=>r.item);
   if(this.ready.length<=LOW)this.filling=true;
   if(this.ready.length===TARGET)this.filling=false;
  }
 }
 // Select at dispatch time so a page can pass waiting detail reads. Never
 // interrupt a request in flight or overlap two calls to the phone API.
 function reader(gap){
  const waiting=[];let running=false,next=0;
  async function drain(){
   if(running)return;
   running=true;
   try{
    while(waiting.length){
     const delay=next-Date.now();if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
     waiting.sort((a,b)=>a.priority-b.priority);
     const job=waiting.shift();
     try{
      if(!job.valid())throw Error('Browse connection changed.');
      next=Date.now()+gap;
      job.resolve(await job.read());
     }catch(e){job.reject(e);}
    }
   }finally{running=false;}
  }
  return (priority,valid,read)=>new Promise((resolve,reject)=>{
   waiting.push({priority,valid,read,resolve,reject});drain();
  });
 }
 return {Reserve,reader,TARGET,LOW,PREVIEWS,DECODE,PAGE};
})();
