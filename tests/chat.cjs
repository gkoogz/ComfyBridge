const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined});
 try{
  const p=await browser.newPage({viewport:{width:390,height:844}}),errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.route('https://bridge.test/**',r=>r.fulfill({path:path.join(__dirname,'../android/assets',new URL(r.request().url()).pathname.slice(1)||'index.html')}));
  await p.addInitScript(()=>{window.Native={configuration:()=>JSON.stringify({device:'test',paired:false}),notificationRoute:()=>''};});
  await p.goto('https://bridge.test');await p.waitForSelector('#connect');
  await p.evaluate(()=>{
   heartbeat=poll=syncSettings=syncNotes=()=>{};connected=true;profileReady=false;
   window.commands=[];window.remote={conversation:'one',revision:0,draft:'',draft_revision:0,draft_device:'test',messages:[],status:'idle',active:null,busy:false,detail:''};
   api=async(route,body)=>{
    commands.push({route,body});
    if(route==='studio/chat/state')return structuredClone(remote);
    if(route==='studio/chat/draft'){remote.draft=body.text;remote.draft_revision++;remote.revision++;return structuredClone(remote);}
    if(route==='studio/chat/send'){
     remote.messages.push({id:body.id,role:'user',content:body.text,status:'complete'},{id:'answer',role:'assistant',content:'',status:'loading',elapsedSeconds:12,elapsedRunning:true});
     remote.active='answer';remote.busy=true;remote.status='loading';remote.draft='';remote.draft_revision++;remote.revision++;return structuredClone(remote);
    }
    if(route==='studio/chat/reset'){remote.messages=[];remote.active=null;remote.busy=false;remote.status='idle';remote.conversation='two';remote.draft='';remote.revision++;return structuredClone(remote);}
    throw Error('Unexpected route '+route);
   };
   for(const kind of ['image','video'])state.settings[kind]={width:1024,height:1536,frames:240,fps:24,steps:4,loras:[],seed:'5',batch:1,model:'fixture',positive:'A mountain valley at sunrise.\nSoft mist and natural colors.',negative:'blurry, low contrast',cfg:5,denoise:1};
   notebook.doc={text:'Keep these notes and stickies.',marks:[{start:0,end:0,color:0}],next:1};
   navigate('image');
  });
  assert.equal(await p.locator('[data-chat-prompt]').count(),2);
  await p.waitForTimeout(400); // Finish the page transition before measuring both edges.
  const actions=await p.locator('.promptActions').first().boundingBox();
  const chatButton=await p.locator('[data-chat-prompt]').first().boundingBox();
  const caret=await p.locator('[data-prompt-height]').first().boundingBox();
  const quickButton=await p.locator('[data-quick-actions=positive] [data-quick-action=open]').boundingBox();
  const next=await p.locator('[data-open-notes]').first().boundingBox();
  assert(Math.abs(next.x-actions.x)<2,'Notepad belongs at the left edge');
  assert(chatButton.x>=next.x+next.width&&quickButton.x>=next.x+next.width);
  assert(Math.abs(caret.x+caret.width-actions.x-actions.width)<2,'Height toggle belongs at the right edge');

  await p.locator('[data-chat-prompt=positive]').click();await p.waitForSelector('#chatText');
  assert(await p.evaluate(()=>page==='image'&&noteColumnOpen));
  assert.equal(await p.locator('#chatText').inputValue(),'A mountain valley at sunrise.\nSoft mist and natural colors.');
  assert.equal(await p.evaluate(()=>chat.snap),1);
  assert.equal(await p.locator('#desktopChatModel').count(),0);
  assert(!await p.evaluate(()=>commands.some(c=>c.route.endsWith('/send'))));
  // The composer grows up to its cap, then owns its own scrolling.
  await p.locator('#chatText').fill(Array(60).fill('A long line of notes about a landscape.').join('\n'));
  const dimensions=await p.evaluate(()=>({field:$('#chatText').clientHeight,screen:innerHeight,scroll:$('#chatText').scrollHeight}));
  assert(dimensions.field<=dimensions.screen*.5+1&&dimensions.scroll>dimensions.field);
  await p.locator('#chatText').fill('Suggest a concise landscape prompt.');
  await p.locator('#chatSend').click();await p.waitForSelector('.chatDots:not([hidden])');
  assert.equal(await p.evaluate(()=>chat.snap),2);
  assert.equal(await p.locator('.user .chatElapsed').count(),0);
  await p.evaluate(()=>{chatTimingAt=performance.now()-2300;paintChatTimers();});
  assert.equal(await p.locator('.chatElapsed').textContent(),'0:14');
  assert.equal(await p.locator('#chatText').inputValue(),'');
  assert.deepEqual(await p.locator('[data-chat-id]').evaluateAll(nodes=>nodes.map(n=>n.classList.contains('assistant')?'assistant':'user')),['assistant','user']);
  assert(await p.evaluate(()=>$('#addSticky').getBoundingClientRect().bottom<$('#chatTray').getBoundingClientRect().top));
  await p.evaluate(()=>{remote.messages[1].content='Sunrise over a mountain valley, soft mist, warm rim light and natural colors.';remote.messages[1].status='responding';remote.revision++;receiveChat(structuredClone(remote));});
  await p.waitForFunction(()=>$('.assistant .chatWords').textContent.length>0);
  await p.waitForFunction(()=>$('.assistant .chatWords').textContent===remote.messages[1].content);
  await p.evaluate(()=>{remote.messages[1].status='complete';remote.messages[1].elapsedSeconds=75;remote.messages[1].elapsedRunning=false;remote.active=null;remote.status='idle';remote.busy=false;remote.revision++;receiveChat(structuredClone(remote));});
  assert(await p.locator('.chatCopy').isVisible());
  await p.evaluate(()=>{chatTimingAt=performance.now()-60000;paintChatTimers();});
  assert.equal(await p.locator('.chatElapsed').textContent(),'1:15');
  const copyBox=await p.locator('.chatCopy').boundingBox(),timerBox=await p.locator('.chatElapsed').boundingBox();
  assert(timerBox.x>=copyBox.x+copyBox.width,'Timer is next to copy');
  assert(Math.abs(timerBox.y+timerBox.height/2-copyBox.y-copyBox.height/2)<2,'Timer and copy are vertically aligned');
  // Long drafts leave room for replies; scrolling compacts them until tapped again.
  await p.evaluate(()=>{chat.draft=Array(70).fill('A quiet mountain valley with soft light.').join('\n');$('#chatText').value=chat.draft;chatChanged();setChatSnap(3);});
  await p.waitForTimeout(350);
  const expanded=await p.locator('#chatText').evaluate(e=>e.clientHeight);
  assert(expanded<=844*.4+1);
  const conversation=await p.locator('#chatMessages').boundingBox();
  await p.mouse.move(conversation.x+20,conversation.y+20);await p.mouse.wheel(0,100);
  await p.waitForTimeout(150);
  const collapsed=await p.locator('#chatText').evaluate(e=>e.clientHeight);
  assert(collapsed<=253&&collapsed<expanded);
  const kept=await p.locator('#chatText').inputValue();
  await p.locator('#chatText').click();
  assert.equal(await p.locator('#chatText').evaluate(e=>e.clientHeight),expanded);
  assert.equal(await p.locator('#chatText').inputValue(),kept);
  await p.evaluate(()=>{chat.draft='';chat.edit=null;remote.draft='';clearTimeout(chatDraftTimer);$('#chatText').value='';setChatSnap(2);});
  // Four magnetic positions, smooth handle drag, and no accidental sidebar gesture.
  await p.evaluate(()=>setChatSnap(0));await p.waitForTimeout(300);assert.equal(await p.locator('#chatGrab').getAttribute('aria-valuenow'),'0');
  assert(await p.evaluate(()=>$('#chatTray').offsetHeight===28));
  await p.locator('#chatGrab').click();await p.waitForTimeout(300);assert.equal(await p.evaluate(()=>chat.snap),1);
  const handle=await p.locator('#chatGrab').boundingBox();await p.mouse.move(handle.x+100,handle.y+10);await p.mouse.down();await p.mouse.move(handle.x+100,handle.y-270,{steps:15});await p.mouse.up();await p.waitForTimeout(300);
  assert.equal(await p.evaluate(()=>chat.snap),2);assert(!await p.evaluate(()=>$('#drawer').classList.contains('open')));
  // The empty conversation surface drags too. A long conversation scrolls instead,
  // and an edge pull moves with resistance before springing back to its snap.
  let surface=await p.locator('#chatMessages').boundingBox();
  await p.mouse.move(surface.x+20,surface.y+surface.height-35);await p.mouse.down();await p.mouse.move(surface.x+20,surface.y+surface.height-265,{steps:12});await p.mouse.up();await p.waitForTimeout(450);
  assert.equal(await p.evaluate(()=>chat.snap),3);
  await p.evaluate(()=>{setChatSnap(2);window.shortReply=remote.messages[1].content;remote.messages[1].content=Array(60).fill('A longer conversation line.').join('\n');remote.revision++;chatShown.set('answer',remote.messages[1].content);receiveChat(structuredClone(remote));});await p.waitForTimeout(350);
  surface=await p.locator('#chatMessages').boundingBox();
  const touchSession=await p.context().newCDPSession(p),touch=async(type,x,y)=>touchSession.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x,y}]});
  const tx=surface.x+surface.width-20,ty=surface.y+surface.height-25;
  await touch('touchStart',tx,ty);for(let n=1;n<=18;n++){await touch('touchMove',tx,ty-(surface.height-50)*n/18);await p.waitForTimeout(12);}await touch('touchEnd');await p.waitForTimeout(900);
  assert(await p.evaluate(()=>$('#chatMessages').scrollTop>50));assert.equal(await p.evaluate(()=>chat.snap),2);
  await p.evaluate(()=>$('#chatMessages').scrollTop=$('#chatMessages').scrollHeight);
  await touch('touchStart',tx,ty);for(let n=1;n<=10;n++){await touch('touchMove',tx,ty-55*n/10);await p.waitForTimeout(12);}
  assert(await p.evaluate(()=>$('#chatTray').offsetHeight>chatStops()[2]));await touch('touchEnd');await p.waitForTimeout(450);
  assert.equal(await p.evaluate(()=>chat.snap),2);assert(await p.evaluate(()=>Math.abs($('#chatTray').offsetHeight-chatStops()[2])<2));
  await p.evaluate(()=>{remote.messages[1].content=shortReply;remote.revision++;chatShown.set('answer',shortReply);receiveChat(structuredClone(remote));$('#chatMessages').scrollTop=0;});
  await p.locator('#chatGrab').focus();await p.keyboard.press('End');await p.waitForTimeout(300);assert.equal(await p.evaluate(()=>chat.snap),3);
  assert(await p.evaluate(()=>$('#chatTray').getBoundingClientRect().top>=$('header').getBoundingClientRect().bottom+60));
  if(process.env.CHAT_SHOT)await p.screenshot({path:process.env.CHAT_SHOT});
  // Prompt bubbles copy only their own plain text, including older labelled replies.
  await p.evaluate(()=>{
   Native.copyText=text=>{window.copiedChat=text;};
   remote.messages[1].content='A suggestion.\n<prompt>**A forest** at sunrise.</prompt>\nUse soft light.';
   remote.revision++;chatShown.clear();receiveChat(structuredClone(remote));
  });
  assert.equal(await p.locator('.chatMessage.assistant').count(),3);
  assert.deepEqual(await p.locator('.chatElapsed').allTextContents(),['1:15','1:15','1:15']);
  await p.locator('[aria-label="Copy prompt"]').click();
  assert.equal(await p.evaluate(()=>copiedChat),'A forest at sunrise.');
  assert(!(await p.locator('#chatMessages').innerText()).includes('**'));
  await p.evaluate(()=>{remote.messages[1].content=shortReply;remote.revision++;chatShown.clear();receiveChat(structuredClone(remote));});
  // An expired conversation must refresh before a dirty draft upload, not loop on HTTP 400.
  await p.evaluate(()=>{
   chat.draft='A quiet forest';chat.edit=crypto.randomUUID();chat.send={id:crypto.randomUUID(),text:chat.draft,conversation:remote.conversation};
   remote.conversation='expired-new';remote.messages=[];remote.revision++;remote.draft='';
   const original=api;api=async(route,body)=>{
    if((route.endsWith('/draft')||route.endsWith('/send'))&&body.conversation!==remote.conversation)throw Error('HTTP 400: The chat was restarted on another device.');
    return original(route,body);
   };
  });
  await p.evaluate(()=>syncChat(true));
  assert.equal(await p.evaluate(()=>chat.snapshot.conversation),'expired-new');
  assert.equal(await p.locator('#chatText').inputValue(),'A quiet forest');
  await p.locator('#chatSend').click();
  assert.equal(await p.evaluate(()=>remote.messages.filter(m=>m.role==='user').length),1);
  assert.equal(await p.evaluate(()=>chatError),'');
  // Reset requires confirmation, only clears the active chat, and leaves Notepad intact.
  await p.locator('#chatNew').click();assert.equal(await p.locator('#modalTitle').textContent(),'New chat');
  assert.equal(await p.evaluate(()=>remote.messages.length),2);await p.locator('#keepChat').click();
  await p.locator('#chatNew').click();await p.locator('#resetChat').click();await p.waitForFunction(()=>!remote.messages.length);
  assert.equal(await p.evaluate(()=>notebook.doc.text),'Keep these notes and stickies.');
  assert.equal(await p.evaluate(()=>notebook.doc.marks.length),1);
  // An older response cannot roll back a reset, and a conflict keeps the local draft.
  await p.evaluate(()=>{const revision=chat.snapshot.revision;receiveChat({...remote,conversation:'old',revision:revision-1});});
  assert.equal(await p.evaluate(()=>chat.snapshot.conversation),'two');
  await p.locator('#chatText').fill('Persistent unsent idea');await p.evaluate(()=>{chat.conflict=true;receiveChat({...remote,revision:remote.revision+1,draft:'Other phone draft',draftConflict:true});});
  assert.equal(await p.locator('#chatText').inputValue(),'Persistent unsent idea');
  await p.evaluate(()=>{connected=false;storeChat();storeNotes();});await p.reload();await p.waitForSelector('#connect');
  assert.equal(await p.evaluate(()=>chat.draft),'Persistent unsent idea');
  await p.evaluate(()=>{chat.draftAt=Date.now()-29*60000;touchChatDraft();});
  assert(await p.evaluate(()=>Date.now()-chat.draftAt<1000));
  await p.evaluate(()=>{chat.draftAt=Date.now()-30*60000;storeChat();});
  await p.reload();await p.waitForSelector('#connect');
  assert.equal(await p.evaluate(()=>chat.draft),'');
  assert.equal(await p.evaluate(()=>chat.edit),null);
  assert.equal(await p.evaluate(()=>notebook.doc.text),'Keep these notes and stickies.');
  assert.deepEqual(errors,[]);
  console.log('Prompt handoff, persistent draft, growth cap, newest-first bubbles, streaming reveal, four snap positions, sticky anchoring, reset confirmation, note preservation, stale responses and draft conflicts passed.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

