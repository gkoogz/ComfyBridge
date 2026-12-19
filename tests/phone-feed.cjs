const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch();
 try{
  const p=await browser.newPage({viewport:{width:390,height:860},hasTouch:true});
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.route('https://bridge.test/**',r=>r.fulfill({path:path.join(__dirname,'../android/assets',new URL(r.request().url()).pathname.slice(1)||'index.html')}));
  let offline=false,downloads=0;
  await p.route('**/model-preview/**',r=>{
   if(offline)return r.abort();
   downloads++;
   return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="390" height="570"><rect width="390" height="570" fill="teal"/></svg>'});
  });
  await p.addInitScript(()=>{
   const key='comfybridge-browse-v2:test';
   const status={account:'1',username:'Test',collections:[],followingIds:[],bans:[],importState:{complete:true}};
   if(!localStorage.getItem(key))localStorage.setItem(key,JSON.stringify({account:'1',status,channel:'reactions',exposureVersion:1,feed:[],strip:[]}));
   window.reads=[];window.pages=0;window.concurrent=0;window.peak=0;
   window.Native={configuration:()=>JSON.stringify({paired:false,fingerprint:'test'}),notificationRoute:()=>'',
    offlineBrowseReady:account=>account==='1',
    offlineBrowseRead:(id,a,op,json)=>{
     const input=JSON.parse(json),kind=op!=='images'?op:input.reactions?'carousel':'feed';
     reads.push({time:Date.now(),kind,cursor:input.cursor});peak=Math.max(peak,++concurrent);
     if(sessionStorage.getItem('offline'))return;
     let result={items:[],nextCursor:null};
     if(kind==='feed'&&sessionStorage.getItem('dry'))result={items:[],nextCursor:++pages};
     else if(kind==='feed'){
      const n=++pages;
      // Two new artists per page. Without deferred interleaving 30/32 posts disappear.
      result={nextCursor:n,items:Array.from({length:32},(_,i)=>({
       id:n*100+i,type:'image',width:390,height:570,url:'06c1e11a-6a5b-465c-b014-2e22104488f6',
       user:{id:n*2+i%2,username:'Artist '+(n*2+i%2)},tagIds:[11,12]
      }))};
     }
     setTimeout(()=>{concurrent--;bridgeResult(id,true,result);},40);
    }};
   window.visibleCards=()=>[...document.querySelectorAll('#browseFeed .browseTile:not(.cardPending)')];
   window.savedBank=async()=>{
    const cache=await caches.open('comfybridge-phone-feed-v1'),keys=await cache.keys();
    return keys.length?(await cache.match(keys[0])).json():null;
   };
  });
  const start=async()=>{
   await p.goto('https://bridge.test');
   await p.evaluate(()=>{heartbeat=poll=syncSettings=()=>{};connected=false;navigate('browse');drawer(false);});
  };
  await start();
  const checks=await p.evaluate(async()=>{
   const artists=i=>[i.creatorId],bank=new PhoneFeed.Reserve('/test/one',artists),allow=()=>true;
   const rows=(start,count)=>Array.from({length:count},(_,i)=>({id:String(start+i),creatorId:String(start+i)}));
   const now=Date.now();
   bank.update([],rows(1,200),allow,now);
   const initial=bank.ready.length===200&&!bank.filling&&bank.ready.every(i=>i.reserveUntil>=now+7*86400000&&i.reserveUntil<=now+14*86400000);
   const taken=bank.ready.slice(0,50);
   bank.update(taken.slice(0,49),[],allow);
   const above=bank.ready.length===151&&!bank.filling;
   bank.update(taken,[],allow);
   const low=bank.ready.length===150&&bank.filling,front=bank.ready.slice(0,25).map(i=>i.id).join();
   bank.update(taken,rows(201,50),allow);
   const protectedHead=bank.ready.length===200&&!bank.filling&&bank.ready.slice(0,25).map(i=>i.id).join()===front&&bank.ready[25].id==='201';
   bank.update(taken,rows(201,50),i=>i.id!=='203');
   const filtered=bank.ready.length===199&&!bank.ready.some(i=>i.id==='203');
   bank.update([],[],allow,now+15*86400000);
   const expired=bank.ready.length===0;
   bank.update([],rows(1,1),allow);
   const reeligible=bank.ready[0]?.id==='1';
   const issue=PhoneFeed.reader(20),order=[];
   await Promise.all([1,2,0].map(n=>issue(n,allow,()=>order.push(n))));
   return {initial,above,low,protectedHead,filtered,expired,reeligible,priority:order.join()==='1,0,2'};
  });
  for(const [name,value] of Object.entries(checks))assert(value,name);
  await p.waitForFunction(()=>visibleCards().length>=10);
  const waitCache=async fn=>{
   for(let n=0;n<180;n++){if(await p.evaluate(fn))return;await p.waitForTimeout(150);}
   throw Error('Cache did not reach target');
  };
  await waitCache(async()=>{const s=await savedBank();return s&&!s.filling&&s.items.length>=200;});
  await waitCache(async()=>{const c=await caches.open('comfybridge-browse-v1');return (await c.keys()).filter(k=>k.url.endsWith('/thumb')).length>=25;});
  const sample=await p.evaluate(async()=>{
   const bank=await savedBank(),cards=visibleCards(),all=cards.map(el=>el.browseItem);
   const used=new Set(all.map(i=>i.id));all.push(...bank.items.filter(i=>!used.has(i.id)));
   const ordered=all.slice(0,200);
   return {pages,peak,spaced:ordered.every((i,n)=>!ordered.slice(Math.max(0,n-9),n).some(j=>j.creatorId===i.creatorId)),
    unique:new Set(ordered.map(i=>i.id)).size,readGap:Math.min(...reads.slice(1).map((r,i)=>r.time-reads[i].time)),
    decoded:cards.filter(el=>el.querySelector('img').naturalWidth).length,
    items:bank.items.length};
  });
  console.log('Direct For You',sample,'media downloads',downloads);
  assert.equal(sample.peak,1);assert(sample.spaced);assert.equal(sample.unique,200);
  assert(sample.pages<=8&&sample.readGap>=880&&sample.decoded>=10);
  // Keep consuming the live ready window until a real refill crosses 150.
  for(let n=5;n<=75;n+=5){
   await p.waitForFunction(index=>visibleCards().length>index,n,{timeout:5000});
   await p.evaluate(index=>{
    const w=document.querySelector('#workspace');
    w.scrollTop+=visibleCards()[index].getBoundingClientRect().top-w.getBoundingClientRect().top;
   },n);
   await p.waitForTimeout(170);
  }
  await p.waitForFunction(()=>pages>7,null,{timeout:6000});
  assert.equal(await p.evaluate(()=>reads.filter(r=>r.kind==='feed')[7].cursor),7);
  await waitCache(async()=>{const s=await savedBank();return s&&!s.filling&&s.items.length>=200;});
  const longScroll=await p.evaluate(()=>{
   const shown=visibleCards().map(el=>el.browseItem);
   return {cards:shown.length,pages,distinct:new Set(shown.map(i=>i.id)).size,
    spaced:shown.every((i,n)=>!shown.slice(Math.max(0,n-9),n).some(j=>j.creatorId===i.creatorId))};
  });
  console.log('After refill',longScroll);
  assert(longScroll.spaced&&longScroll.cards===longScroll.distinct&&longScroll.cards>75);
  // A restart with neither PC nor upstream responses can still page past the ten-card snapshot.
  offline=true;
  await p.evaluate(()=>sessionStorage.setItem('offline','1'));
  await start();
  await p.waitForFunction(()=>visibleCards().length>=8);
  await p.evaluate(()=>{const w=document.querySelector('#workspace');w.scrollTop=visibleCards()[5].offsetTop;});
  await p.waitForFunction(()=>visibleCards().length>=14,null,{timeout:4000});
  assert(await p.evaluate(()=>visibleCards().every(el=>el.querySelector('img').naturalWidth>0)));
  // An empty page with a cursor should neither stall immediately nor spin forever.
  offline=false;
  await p.evaluate(async()=>{
   localStorage.clear();await caches.delete('comfybridge-phone-feed-v1');
   sessionStorage.removeItem('offline');sessionStorage.setItem('dry','1');
  });
  await start();
  await p.waitForFunction(()=>pages>=3,null,{timeout:8000});
  await p.waitForTimeout(1350);
  assert.equal(await p.evaluate(()=>pages),3);
  await p.waitForFunction(()=>pages===4,null,{timeout:5000});
  assert.deepEqual(errors,[]);
  console.log('Phone reserve refill thresholds, reuse, expiry, request priority, previews and offline paging passed.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
