const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});
 try{
  for(const desktop of [false,true]){
   const p=await browser.newPage({viewport:desktop?{width:1350,height:810}:{width:390,height:844},hasTouch:!desktop});
   const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4500);
   await p.route('https://bridge.test/**',r=>r.fulfill({path:path.join(__dirname,'../android/assets',new URL(r.request().url()).pathname.slice(1)||'index.html')}));
   await p.addInitScript(d=>{
    const config={paired:false,device:'pc',version:'0.1.0-beta.148'};
    if(!d){window.Native={configuration:()=>JSON.stringify(config),notificationRoute:()=>''};return;}
    window.Desktop=true;window.desktopConfiguration=config;
    const callbacks=[];window.chrome??={};window.chrome.webview={addEventListener:(n,cb)=>callbacks.push(cb),postMessage:m=>{
     const value=m.op==='status'?{online:false,phones:0,addresses:[]}:m.op==='local'?[]:{};
     setTimeout(()=>callbacks.forEach(cb=>cb({data:{id:m.id,ok:true,value}})),2);
    }};
   },desktop);
   await p.goto('https://bridge.test');await p.waitForSelector(desktop?'#desktopPower':'#connect');
   await p.evaluate(()=>{
    heartbeat=poll=syncSettings=syncNotes=()=>{};connected=true;
    window.turns=[];window.cancelled=[];
    const current={id:'ses_first',title:'Review the layout',agent:'build',model:{id:'tuned',providerID:'inkling'},directory:'D:\\Design',time:{updated:Date.now()}};
    window.fixture={sessions:[current,{...current,id:'ses_other',title:'Plan a release'}],active:[],agents:[{id:'build'}],models:[{id:'tuned',providerID:'inkling',name:'Inkling 2 Mini',limit:196608}],home:'D:\\Design',gated:true,queue:true,jobs:[],queueCount:1};
    api=async(route,b)=>{
     if(route==='agent/sessions')return fixture;
     if(route==='agent/automations')return {items:[{id:'timer',name:'Daily checks',status:'active',trigger:{type:'every',every:'1 day'}}]};
     if(route==='agent/new'){const s={...current,id:'ses_new',title:'New session'};fixture.sessions.unshift(s);return s;}
     if(route==='agent/send'){turns.push(b);fixture.jobs.push({...b,mine:true,status:'pending',stage:'Queued on PC'});return {id:b.id};}
     if(route==='stop'){cancelled.push(b.batch);fixture.jobs=[];return {};}
     if(route==='agent/view')return {session:fixture.sessions.find(s=>s.id===b.session),stats:{used:100000,limit:196608,rate:31.2},
      jobs:fixture.jobs,inbox:[],permissions:[],forms:[],messages:[{id:'msg_1',type:'user',text:'Check the layout on both screens.'},{id:'msg_2',type:'assistant',parts:[{type:'tool',name:'read',input:'index.html',output:'<img onerror=alert(1)>',status:'complete'},{type:'text',text:'Both layouts fit. **Ready** for review.'}]}]};
     return {};
    };
   });
   assert.equal(await p.locator('[data-nav=notepad]').count(),0);
   assert.equal(await p.locator('#drawer nav button').first().getAttribute('data-nav'),'agent');
   await p.click('[data-nav=agent]');await p.waitForSelector('[data-agent-session=ses_first]');
   assert(await p.locator('#drawer').evaluate(d=>!d.classList.contains('open')));
   await p.click('[data-agent-session=ses_first]');await p.waitForSelector('.agentTool');
   assert.equal(await p.locator('#agentContext span').innerText(),'100k');
   assert.equal(await p.locator('#agentRate').innerText(),'31.2 tok/s');
   assert.equal(await p.locator('#agentStream img').count(),0);
   assert(await p.evaluate(()=>$('#agentDrawer').offsetWidth===$('#drawer').offsetWidth));
   assert(await p.evaluate(()=>$('#agentSubmit').getBoundingClientRect().right<=innerWidth&&$('#agentSubmit').getBoundingClientRect().bottom<=innerHeight));
   if(desktop){
    const columns=()=>p.evaluate(()=>['drawer','agentDrawer','workspace'].map(id=>{
     const el=document.getElementById(id),r=el.getBoundingClientRect();return [r.left,r.right,el.inert];
    }));
    assert.deepEqual(await columns(),[[0,330,false],[330,660,false],[660,1350,false]]);
    await p.click('#agentDismiss');assert.equal((await columns())[2][0],330);
    await p.click('#hamburger');
    await p.setViewportSize({width:1024,height:810});await p.waitForTimeout(320);
    assert.equal((await columns())[2][0],330);
    await p.click('#agentBridge');await p.waitForSelector('#drawer.open');
    await p.setViewportSize({width:1140,height:810});await p.waitForTimeout(320);
    assert.deepEqual(await columns(),[[0,330,false],[330,660,false],[660,1140,false]]);
   }
   if(!desktop){
    const c=await p.context().newCDPSession(p);
    async function swipe(dx,x=33){
     await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y:372}]});
     for(let i=1;i<=8;i++){await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/8,y:372}]});await p.waitForTimeout(15);}
     await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await p.waitForTimeout(370);
    }
    await swipe(205);assert(await p.evaluate(()=>Agent.isOpen()&&!$('#drawer').classList.contains('open')));
    await swipe(205);assert(await p.evaluate(()=>Agent.isOpen()&&$('#drawer').classList.contains('open')&&document.elementFromPoint(50,150).closest('#drawer')!==null));
    await swipe(-205,270);assert(await p.evaluate(()=>Agent.isOpen()&&!$('#drawer').classList.contains('open')));
    await swipe(-205,270);assert(await p.evaluate(()=>!Agent.isOpen()));
    await p.click('#hamburger');
   }
   await p.click('#agentTimers');await p.waitForSelector('[data-auto]');await p.click('#modalClose');
   await p.click('#agentNew');await p.click('#newAgentForm button');
   await p.waitForFunction(()=>document.querySelector('#agentTitle').textContent==='New session');
   await p.fill('#agentText','Make a neutral test');await p.click('#agentSubmit');await p.waitForSelector('[data-drop]');
   assert.equal(await p.evaluate(()=>turns.length),1);await p.click('[data-drop]');
   assert(await p.evaluate(()=>cancelled[0]===turns[0].id));
   await p.click('#agentQueue');await p.click('[data-nav=image]');await p.waitForSelector('#noteColumn',{state:'attached'});
   assert(await p.evaluate(()=>!Agent.isOpen()&&!$('#workspace').inert));
   assert.deepEqual(errors,[]);await p.close();console.log(desktop?'Desktop Agent passed':'Touch Agent passed');
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
