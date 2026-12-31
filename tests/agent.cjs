const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});
 try{
  for(const desktop of [false,true]){
   const p=await browser.newPage({viewport:desktop?{width:1350,height:810}:{width:390,height:844},hasTouch:!desktop});
   if(desktop)await p.emulateMedia({reducedMotion:'reduce'});
   const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4500);
   await p.route('https://bridge.test/**',r=>r.fulfill({path:path.join(__dirname,'../android/assets',new URL(r.request().url()).pathname.slice(1)||'index.html')}));
   await p.addInitScript(d=>{
    const config={paired:false,device:'pc',version:'0.1.0-beta.173'};
    if(!d){window.Native={configuration:()=>JSON.stringify(config),notificationRoute:()=>''};return;}
    window.Desktop=true;window.desktopConfiguration=config;
    const callbacks=[];window.chrome??={};window.chrome.webview={addEventListener:(n,cb)=>callbacks.push(cb),postMessage:m=>{
     const value=m.op==='status'?{online:!!window.turns,phones:0,addresses:[]}:m.op==='local'?[]:{};
     setTimeout(()=>callbacks.forEach(cb=>cb({data:{id:m.id,ok:true,value}})),2);
    }};
   },desktop);
   await p.goto('https://bridge.test');await p.waitForSelector(desktop?'#desktopPower':'#connect');
   await p.evaluate(()=>{
    heartbeat=poll=syncSettings=syncNotes=()=>{};connected=true;
    window.turns=[];window.cancelled=[];
    const current={id:'ses_first',title:'Review the layout',agent:'build',model:{id:'tuned',providerID:'inkling'},directory:'D:\\Design',time:{updated:Date.now()}};
    window.fixture={scheduled:['ses_first'],sessions:[current,{...current,id:'ses_other',title:'Plan a release',scheduledRun:true,parentID:'ses_first'}],active:[],agents:[{id:'build',name:'Build'},{id:'plan',name:'Plan'}],defaultModel:{id:'tuned',providerID:'inkling'},models:[{id:'local',providerID:'inkling',name:'Local alternate',limit:96000},{id:'tuned',providerID:'inkling',name:'Inkling 2 Mini',limit:196608}],home:'D:\\Design',gated:true,queue:true,jobs:[],queueCount:1};
    api=async(route,b)=>{
     if(route==='agent/sessions')return fixture;
     if(route==='agent/automations')return {items:[{id:'timer',name:'Daily checks',status:'active',trigger:{type:'every',every:'1 day'}}]};
     if(route==='agent/model'){window.changedModel=b;if(!window.retriedModel){window.retriedModel=true;throw Error('Model unavailable');}return {};}
     if(route==='agent/new'){window.creationCount=(window.creationCount||0)+1;window.creation=b;const s={...current,directory:b.directory,agent:b.agent,id:'ses_new',title:'New session'};fixture.sessions.unshift(s);return s;}
     if(route==='agent/send'){turns.push(b);fixture.jobs.push({...b,mine:true,status:'pending',stage:'Queued on PC'});return {id:b.id};}
     if(route==='stop'){cancelled.push(b.batch);fixture.jobs=[];return {};}
     if(route==='agent/view')return {session:fixture.sessions.find(s=>s.id===b.session),stats:{used:100000,limit:196608,rate:31.2},
      jobs:fixture.jobs,inbox:[],permissions:[],forms:[],messages:[{id:'msg_1',type:'user',text:'Check the layout on both screens.'},{id:'msg_2',type:'assistant',parts:[{type:'tool',name:'read',input:'index.html',output:'<img onerror=alert(1)>',status:'complete'},{type:'text',text:'Both layouts fit. **Ready** for review.'}]}]};
     return {};
    };
   });
   assert.equal(await p.locator('[data-nav=notepad]').count(),0);
   assert.equal(await p.locator('#drawer nav button').first().getAttribute('data-nav'),'agent');
   await p.evaluate(()=>{
    const original=api, gate=new Promise(r=>window.readyList=r);let first=true;
    api=async(route,b)=>{if(first&&route==='agent/sessions'){first=false;await gate;return {...fixture,sessions:[]};}return original(route,b);};
   });
   await p.click('[data-nav=agent]');
   assert(await p.locator('#agentList .spinner').isVisible());
   assert(await p.locator('#agentStream .spinner').isVisible());
   assert.equal(await p.locator('#agentStart').isVisible(),false);
   await p.evaluate(()=>readyList());
   await p.waitForFunction(()=>document.querySelector('#agentList').textContent.includes('No matching sessions'));
   assert(await p.locator('#agentStart').isVisible());
   await p.evaluate(()=>Agent.connection(true));
   await p.waitForSelector('[data-agent-session=ses_first]');
   assert(await p.locator('#drawer').evaluate(d=>!d.classList.contains('open')));
   assert(await p.locator('[data-agent-session=ses_first] .scheduleClock').isVisible());
   assert(await p.locator('[data-agent-session=ses_other] [aria-label="Automation run"]').isVisible());
   await p.click('[data-agent-session=ses_first]');await p.waitForSelector('.agentTool');
   if(desktop){
    await p.evaluate(()=>{
     const original=api, gate=new Promise(r=>window.resumeAgent=r);window.slowLists=0;
     api=async(path,body)=>{if(path==='agent/sessions'||path==='agent/view'){if(path==='agent/sessions')slowLists++;await gate;}return original(path,body);};
     Agent.leave();connected=false;Agent.render();
    });
    assert((await p.locator('#agentStream').innerText()).includes('Check the layout'));
    assert((await p.locator('#agentError').innerText()).includes('local ComfyBridge'));
    await p.evaluate(()=>{connected=true;Agent.connection(true);Agent.connection(true);});
    assert.equal(await p.evaluate(()=>slowLists),1);
    await p.evaluate(()=>resumeAgent());
    await p.waitForFunction(()=>document.querySelector('#agentContext span').textContent==='100k');
   }
   for(const [router,state] of [['starting','checking'],['auth failed','offline'],['ready','ready']]){
    await p.evaluate(router=>Agent.health({service:'ready',router}),router);
    assert.equal(await p.locator('#statusDot').getAttribute('data-health'),state);
    assert.equal(await p.locator('[data-nav=agent]').getAttribute('data-health'),state);
    assert((await p.locator('#agentHealth').textContent()).includes('Inkling '+router));
   }
   assert.equal(await p.locator('#agentContext span').innerText(),'100k');
   assert.equal(await p.locator('#agentRate').innerText(),'31.2 tok/s');
   assert.equal(await p.locator('#agentStream img').count(),0);
   assert(await p.evaluate(()=>$('#agentDrawer').offsetWidth===$('#drawer').offsetWidth));
   assert(await p.evaluate(()=>$('#agentSubmit').getBoundingClientRect().right<=innerWidth&&$('#agentSubmit').getBoundingClientRect().bottom<=innerHeight));
   const centered=async selector=>assert(await p.locator(selector).evaluate(button=>{
    const b=button.getBoundingClientRect(),s=button.querySelector('path').getBoundingClientRect();
    return s.width>10&&Math.abs(s.left+s.right-b.left-b.right)<1.1&&Math.abs(s.top+s.bottom-b.top-b.bottom)<1.1;
   }),selector+' icon is off center');
   await centered('#agentSubmit');
   const editor=p.locator('#agentText'),view=p.viewportSize();
   const measure=()=>editor.evaluate(el=>({
    height:el.clientHeight,overflow:el.scrollHeight-el.clientHeight,
    send:document.getElementById('agentSubmit').getBoundingClientRect().bottom
   }));
   const initial=await measure();
   assert.equal(initial.height,59);
   await editor.fill('Line one');
   await editor.press('Shift+Enter');
   assert.deepEqual(await measure(),initial);
   await editor.press('Shift+Enter');
   assert((await measure()).height>initial.height);
   await p.keyboard.insertText('Another line\n'.repeat(8));
   const expanded=await measure();
   assert(expanded.height>180&&expanded.height<view.height/2&&expanded.overflow===0);
   await editor.fill('wrapped text '.repeat(250));
   const full=await measure();
   assert.equal(full.height,view.height/2);
   assert(full.overflow>0&&full.send===initial.send);
   assert(await editor.evaluate(el=>{el.scrollTop=30;return el.scrollTop===30;}));
   await p.setViewportSize({...view,height:560});
   await p.waitForFunction(()=>document.getElementById('agentText').clientHeight===280);
   if(!desktop){
    await p.setViewportSize({...view,height:333});
    assert((await measure()).send<=333);
   }
   await p.setViewportSize(view);
   await p.waitForFunction(()=>document.getElementById('agentText').clientHeight===innerHeight/2);
   if(!desktop)await p.click('#hamburger');
   await p.click('[data-agent-session=ses_other]');
   assert.equal((await measure()).height,initial.height);
   if(!desktop)await p.click('#hamburger');
   await p.click('[data-agent-session=ses_first]');
   assert.equal((await measure()).height,full.height);
   await editor.selectText();await p.keyboard.press('Backspace');
   assert.deepEqual(await measure(),initial);
   if(desktop){
    const columns=()=>p.evaluate(()=>['drawer','agentDrawer','workspace'].map(id=>{
     const el=document.getElementById(id),r=el.getBoundingClientRect();return [r.left,r.right,el.inert];
    }));
    assert.deepEqual(await columns(),[[0,330,false],[330,660,false],[660,1350,false]]);
    await centered('#desktopSetup');await p.click('#desktopSetup');await centered('#desktopSetup');assert(!await p.locator('#desktopAddress').isVisible());assert(await p.locator('#desktopPower').isVisible());await p.click('#desktopSetup');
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
   await p.click('#agentTimers');await p.waitForSelector('[data-auto]');assert(!await p.locator('#modal').isVisible());await p.click('#backToChat');if(!desktop)await p.click('#hamburger');
   await p.click('#agentNew');
   assert(!await p.locator('#modal').isVisible());
   assert.equal(await p.locator('#agentMode').innerText(),'Build');
   assert.equal(await p.locator('#agentModel').innerText(),'Inkling 2 Mini');
   assert(await p.locator('#agentFolder').isVisible());
   assert(await p.evaluate(()=>document.activeElement.id==='agentText'&&!window.creation));
   assert(await p.evaluate(()=>Math.abs($('#agentFolder').getBoundingClientRect().left-$('#agentModel').getBoundingClientRect().right)<10&&$('#agentSubmit').getBoundingClientRect().right<=innerWidth));
   await p.click('#agentMode');await p.locator('#agentFloat button').filter({hasText:'Plan'}).click();
   await p.click('#agentModel');await p.locator('#agentFloat button').filter({hasText:'Local alternate'}).click();
   await p.click('#agentFolder');await p.fill('#agentFolderPath','D:\\Projects\\[Demo]');await p.click('#agentFolderForm button');
   await editor.fill('Message in progress');
   await p.evaluate(()=>Agent.connection(true));await p.waitForTimeout(120);
   assert.equal(await editor.inputValue(),'Message in progress');
   if(!desktop)await p.click('#hamburger');
   await p.click('[data-agent-session=ses_first]');await p.waitForSelector('.agentTool');
   if(!desktop)await p.click('#hamburger');
   await p.click('#agentNew');
   assert.equal(await p.locator('#agentMode').innerText(),'Plan');
   assert.equal(await p.locator('#agentModel').innerText(),'Local alternate');
   assert.equal(await p.locator('#agentFolder').getAttribute('title'),'D:\\Projects\\[Demo]');
   assert.equal(await editor.inputValue(),'Message in progress');
   assert(await p.evaluate(()=>!window.creation&&!turns.length));
   await p.waitForFunction(()=>document.querySelector('#agentTitle').textContent==='New session');
   await editor.fill('Make a neutral test\n'.repeat(35));await p.click('#agentSubmit');
   await p.waitForFunction(()=>window.retriedModel&&!document.querySelector('#agentSubmit').disabled);
   assert(await p.evaluate(()=>!turns.length&&creationCount===1));
   assert((await editor.inputValue()).includes('neutral test'));
   await p.click('#agentSubmit');await p.waitForSelector('[data-drop]');
   assert(await p.evaluate(()=>creationCount===1));
   assert.equal(await editor.inputValue(),'');
   assert(await p.evaluate(()=>creation.directory==='D:\\Projects\\[Demo]'&&creation.agent==='plan'&&changedModel.id==='local'&&changedModel.session===turns[0].session));
   assert(!await p.locator('#agentFolder').isVisible());
   assert.equal((await measure()).height,initial.height);
   assert.equal(await p.evaluate(()=>turns.length),1);await p.click('[data-drop]');
   assert(await p.evaluate(()=>cancelled[0]===turns[0].id));
   await p.click('#agentModel');await p.waitForSelector('#agentFloat [data-choice]');await p.keyboard.press('Escape');
   await p.evaluate(()=>{
    const base=api;
    api=async(route,b)=>{
     const v=await base(route,b);
     if(route==='agent/view'){
      v.busy=true;v.stats={...v.stats,live:true,phase:'Running shell',turnRate:21,started:Date.now()-12000,now:Date.now()};
      v.jobs=[{session:b.session,id:'a',mine:true,status:'running',stage:'Agent working'}];
      v.messages=[{id:'msg_3',type:'assistant',parts:[{type:'text',text:'## Progress\n\n- abc\n- def\n\n~~~js\nlet x=1\n~~~'},...Array.from({length:3},(_,i)=>({type:'tool',name:'execute',input:'step '+i,output:'done',status:'completed'}))]},{id:'msg_4',type:'assistant',parts:[{type:'text',text:'  '},{type:'tool',name:'execute',input:'last',status:'running'}]}];
     }
     return v;
    };
    Agent.connection(true);
   });
   await p.waitForSelector('#agentStop');
   await p.waitForFunction(()=>document.querySelector('.toolOutputs section:last-child pre')?.textContent==='last');
   assert.equal(await p.locator('.toolRun > summary').first().textContent(),'execute × 4');
   assert.equal(await p.locator('.toolRun').count(),1);
   assert.equal(await p.locator('.toolRun details').count(),0);
   assert.equal(await p.locator('.toolOutputs > section').count(),4);
   assert(await p.locator('.toolOutputs pre').last().isVisible());
   await p.click('.toolRun > summary');await p.evaluate(()=>Agent.connection(true));await p.waitForTimeout(200);
   assert(!await p.locator('.toolOutputs').isVisible());
   assert(await p.locator('.toolRun').evaluate(d=>{
    const r=d.getBoundingClientRect(),b=d.querySelector('summary').getBoundingClientRect();
    return r.height<=36&&Math.abs((r.top+r.bottom-b.top-b.bottom)/2)<1;
   }));
   await p.click('.toolRun > summary');
   assert.deepEqual(await p.locator('.toolOutputs pre').evaluateAll(nodes=>nodes.map(n=>n.textContent.split('\n')[0])),['step 0','step 1','step 2','last']);
   for(const sel of ['h2','ul li','pre code'])assert(await p.locator('#agentStream '+sel).count());
   await p.click('#agentRate');await p.waitForSelector('#meterDetail');await p.keyboard.press('Escape');
   for(const delivery of ['steer','queue']){
    await p.fill('#agentText','Test '+delivery);await p.click('#agentSubmit');
    await p.click('#agentFloat button[value='+delivery+']');
    await p.waitForFunction(d=>turns.at(-1).delivery===d,delivery);
   }
   // New snapshots arrive before playback has consumed the preceding one.
   await p.evaluate(()=>{
    const base=api;
    window.burst={id:'msg_burst',type:'assistant',parts:[{type:'text',text:'Streaming '.repeat(26)}]};
    api=async(route,b)=>{
     const v=await base(route,b);
     if(route==='agent/view')v.messages=[structuredClone(burst)];
     return v;
    };
    Agent.connection(true);
   });
   const prose='[data-mid=msg_burst] .agentProse';
   await p.waitForSelector(prose);
   const original=await p.locator(prose).elementHandle();
   const count=await original.evaluate(n=>n.textContent.length);assert(count>0&&count<260);
   await p.evaluate(()=>{burst.parts[0].text+='more '.repeat(64)+'done';Agent.connection(true);});
   await p.waitForTimeout(200);
   assert(await original.evaluate((n,len)=>n.isConnected&&n.textContent.length>len&&n.textContent.length<584,count));
   await p.waitForFunction(()=>document.querySelector('[data-mid=msg_burst] .agentProse')?.textContent.includes('done'),null,{timeout:6000});
   const result=await p.evaluate(async()=>{
    const start=performance.now();
    const output='0123456789'.repeat(1100);
    burst.parts.push({type:'tool',name:'shell',input:'echo',output,status:'completed'});
    Agent.connection(true);
    let card,previous=0,frames=0,stable=true;
    while(performance.now()-start<6200){
     await new Promise(requestAnimationFrame);
     const node=document.querySelector('[data-mid=msg_burst] .agentTool pre');
     if(!node)continue;
     card??=node;
     stable&&=card===node&&node.textContent.length>=previous;
     if(node.textContent.length>previous)frames++;
     previous=node.textContent.length;
     if(node.textContent==='echo\n'+output)break;
    }
    return {frames,stable,previous,ms:Math.round(performance.now()-start)};
   });
   console.log('Large tool output',result);
   assert(result.stable&&result.frames>10&&result.previous===11005&&result.ms<6000);
   await p.click('#agentQueue');await p.click('[data-nav=image]');await p.waitForSelector('#noteColumn',{state:'attached'});
   assert(await p.evaluate(()=>!Agent.isOpen()&&!$('#workspace').inert));
   assert.deepEqual(errors,[]);await p.close();console.log(desktop?'Desktop Agent passed':'Touch Agent passed');
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
