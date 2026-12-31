// Exercise the shared PC queue control on a narrow phone and in Windows Studio.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});
 try{
  for(const desktop of [false,true]){
   const p=await browser.newPage({viewport:desktop?{width:1280,height:780}:{width:360,height:740},hasTouch:!desktop});
   p.setDefaultTimeout(4500);
   const errors=[];p.on('pageerror',e=>errors.push(e.stack));
   await p.route('https://bridge.test/**',r=>r.fulfill({path:path.join(__dirname,'../android/assets',new URL(r.request().url()).pathname.slice(1)||'index.html')}));
   await p.addInitScript(d=>{
    const config={paired:false,device:'pc'};
    if(!d){window.Native={configuration:()=>JSON.stringify(config),notificationRoute:()=>''};return;}
    window.Desktop=true;window.desktopConfiguration=config;
    const c=[];window.chrome??={};window.chrome.webview={addEventListener:(n,cb)=>c.push(cb),postMessage:m=>{
     const value=m.op==='status'?{online:false,phones:0,addresses:[]}:m.op==='local'?[]:{};
     setTimeout(()=>c.forEach(cb=>cb({data:{id:m.id,ok:true,value}})),2);
    }};
   },desktop);
   await p.goto('https://bridge.test');await p.waitForSelector(desktop?'#desktopPower':'#connect');
   await p.evaluate(()=>{
    poll=heartbeat=syncSettings=()=>{};connected=true;queueProtocol=21;
    window.sent=[];api=async(route,b)=>{
     if(route!=='queue-pause')return {};
     sent.push(b);return {queueControl:{paused:b.paused,revision:b.revision+1,waiting:jobs.filter(j=>j.status==='pending').length}};
    };
    jobs=['running','pending','pending'].map((status,i)=>({id:'j'+i,batch:'b'+i,kind:'agent',owner:'pc',created:100+i,progress:0,ordinal:1,total:1,status}));
    queueHistory=jobs;active='j0';queueControl={paused:false,revision:0,waiting:2};
    if(!window.Desktop)drawer(true);
    renderBridge();updateBridgeActivity();
   });
   const btn=p.locator('#queueList .queuePause'),card=p.locator('#queueList .historyCard');
   await btn.waitFor();
   assert.equal(await btn.textContent(),'Pause');
   await p.locator('#queueList .foldToggle').click();
   await btn.click();
   assert.equal(await btn.textContent(),'Resume 2');
   assert(await card.evaluate(el=>el.classList.contains('folded')));
   assert(await p.locator('#bridgeCommands [data-action="all"]').isVisible());
   assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   await p.evaluate(()=>{jobs[0].status='complete';active=null;updateBridgeActivity();});
   assert.match(await p.locator('#bridgeActivity .progress').textContent(),/Queue paused/);
   await p.evaluate(()=>{jobs[1].status='cancelled';queueControl.waiting=1;updateBridgeActivity();});
   assert.equal(await btn.textContent(),'Resume 1');
   await btn.click();
   assert.deepEqual(await p.evaluate(()=>sent),[{paused:true,revision:0},{paused:false,revision:1}]);
   await p.evaluate(()=>{
    acceptQueueControl({paused:true,revision:1,waiting:4});updateBridgeActivity();
   });
   assert.equal(await btn.textContent(),'Pause');
   await p.evaluate(()=>{jobs=[];queueHistory=[];updateBridgeActivity();});
   await btn.click();
   assert.equal(await btn.textContent(),'Resume 0');
   await btn.click();
   await p.evaluate(()=>{queueControl=null;queueProtocol=20;updateBridgeActivity();});
   assert(await btn.isHidden());assert.deepEqual(errors,[]);
   await p.close();
  }
  console.log('Pause, live counts, folded controls, empty queue and older PC fallback passed on phone and desktop.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
