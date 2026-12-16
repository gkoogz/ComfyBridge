// Isolated phone UI: frames arrive asynchronously while the queue advances.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});
 try{
  const p=await browser.newPage({viewport:{width:360,height:740}});
  await p.route('https://bridge.test/**',r=>r.fulfill({path:path.join(__dirname,'../android/assets',new URL(r.request().url()).pathname.slice(1)||'index.html')}));
  await p.route('**/thumb/output',r=>r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>'}));
  await p.addInitScript(()=>{window.Native={configuration:()=>JSON.stringify({device:'one',paired:false}),notificationRoute:()=>''};});
  await p.goto('https://bridge.test');await p.waitForSelector('#connect');
  await p.evaluate(()=>{
   window.poll=window.heartbeat=window.syncSettings=async()=>{};
   const canvas=document.createElement('canvas');canvas.width=4;canvas.height=3;
   const blob=()=>new Promise(resolve=>canvas.toBlob(resolve));
   window.deliver=null;window.requests=[];
   window.fetch=(url,{signal})=>new Promise((resolve,reject)=>{
    requests.push(url);signal.addEventListener('abort',()=>reject(Error('Aborted')),{once:true});
    window.deliver=async rev=>{window.deliver=null;resolve(new Response(await blob(),{headers:{'X-Preview-Revision':String(rev)}}));};
   });
   state.settings.video={width:256,height:384,frames:22,fps:12,steps:4,loras:[],seed:'1',batch:1};
   connected=true;queueProtocol=15;imagePreviewProtocol=true;page='video';active='first';
   jobs=['running','pending','complete'].map((status,i)=>({id:['first','next','old'][i],kind:'video',status,created:100+i,owner:'two',progress:0}));
   queueHistory=jobs;drawer(false);renderGenerator();updateProgress();
  });
  let rows=p.locator('#generatorQueue .foldBody .queueJob');
  const summary=p.locator('#generatorQueue .foldSummary');
  assert.equal(await p.locator('.inflightThumb').count(),2);
  assert(await p.locator('[data-live-job=next] .waitingDots').isVisible());
  await p.locator('[data-live-job=first]').click();
  assert(await p.locator('#result .previewBusy').isVisible());
  const rings=()=>rows.locator('.jobSpinner').count();
  assert.equal(await rings(),1);assert.equal(await rows.nth(0).locator('img').count(),0);
  assert.equal(await rows.nth(0).locator('.waitingDots i').count(),3);
  assert.equal(await rows.nth(0).locator('.jobElapsed').getAttribute('data-clock'),'next');
  assert.equal(await summary.locator('.queueJob').first().locator('.waitingDots').count(),1);
  assert.equal(await summary.locator('.queueJob').last().locator('.jobSpinner').count(),1);
  assert.equal(await summary.locator('.queueJob').count(),2);
  assert.equal(await summary.locator('.jobThumb').count(),2);
  assert.equal(await summary.locator('.foldQueueCount').textContent(),'1 in the last 24 hours');
  assert.equal(await rows.nth(1).locator('.jobSpinner').evaluate(el=>getComputedStyle(el).animationPlayState),'running');
  for(const rev of [1,2]){
   await p.waitForFunction(()=>!!window.deliver);await p.evaluate(n=>deliver(n),rev);
   await p.waitForFunction(n=>{const img=$('.foldSummary .queuePreview'),head=$('#livePreview');return frames.get('first')?.revision===n&&img?.naturalWidth===4&&!img.hidden&&head.src===img.src;},rev);
   await p.waitForFunction(()=>$('#result .watchPixels')?.naturalWidth===4&&$('#result .watchPixels').src===$('#livePreview').src);
  }
  assert.deepEqual(await p.evaluate(()=>requests),['/preview/first?after=-1','/preview/first?after=1','/preview/first?after=2']);
  await p.evaluate(()=>{jobs[0].status='complete';jobs[0].media='output';active='next';jobs[1].status='running';updateProgress();});
  assert.equal(await rings(),1);assert.equal(await rows.nth(1).locator('[data-output]').count(),1);
  assert.equal(await summary.locator('.foldQueueCount').textContent(),'2 in the last 24 hours');
  assert(await rows.nth(0).locator('img').isHidden());assert(await p.locator('#livePreview').isHidden());
  await p.evaluate(()=>{navigate('browse');drawer(true);renderBridge();});await p.evaluate(()=>deliver(3));
  rows=p.locator('#queueList .queueRows .queueJob');
  await p.waitForFunction(()=>$('#queueList .queuePreview')?.naturalWidth===4&&$('#queueList .queuePreview').dataset.frameJob==='next');
  const pinned=p.locator('#bridgePreview img');
  assert.equal(await pinned.getAttribute('src'),await rows.first().locator('img').getAttribute('src'));
  assert(await p.evaluate(()=>$('#bridgePreview').getBoundingClientRect().right<=$('#bridgeActivity .progress').getBoundingClientRect().left));
  await p.locator('#queueList .foldToggle').click();
  assert(await pinned.isVisible());
  assert(await p.locator('#bridgeCommands [data-action=all]').isVisible());
  await p.locator('#queueList .foldToggle').click();
  await p.evaluate(()=>{jobs[1].status='error';active=null;updateBridgeActivity();});
  assert.equal(await pinned.count(),0);
  assert.equal(await rings(),0);assert.equal(await rows.locator('.queuePreview').count(),0);
  await p.locator('#queueList .foldToggle').click();
  assert.equal(await p.locator('#queueList .foldHead .foldHint').textContent(),'3 in the last 24 hours');
  assert.equal(await p.locator('#queueList .foldSummary').textContent(),'Nothing in queue');
  console.log('Shared video frames, pending dots, job handoff, Bridge queue and terminal states passed.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
