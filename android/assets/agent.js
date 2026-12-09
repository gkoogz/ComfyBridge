'use strict';
// One OpenCode service and one authoritative PC queue. No provider credentials in WebView storage.
const Agent=(()=>{
 const wide=()=>!!window.Desktop&&matchMedia('(min-width:881px)').matches;
 const dualScreen=matchMedia('(min-width:1140px)');
 const dual=()=>!!window.Desktop&&dualScreen.matches;
 const rpc=(action,data={})=>api('agent/'+action,data);
 const opened=()=>$('#agentDrawer').classList.contains('open');
 const short=n=>n>=1000?(n/1000).toFixed(n>=10000?0:1)+'k':String(n);
 const drafts=new Map(),receipts=new Map();
 let list=[],config={},sid='',last=null,archived=false,search='',cursor=null,older=null;
 let generation=0,listSeq=0,viewSeq=0,nextList=0,timer,working=false,scope='',revision='',known={};
 const hasPage=()=>page==='agent'&&!!$('#agentStream');
 const hostID=()=>window.Native?(info().fingerprint||info().device||'desktop'):'preview';
 const running=()=>last?.busy||last?.jobs?.some(j=>j.session===sid);
 const metaText=s=>s.title||'New session';
 const when=ms=>{
  const secs=Math.round((Date.now()-ms)/1000);
  return secs<60?'now':secs<3600?Math.floor(secs/60)+'m':secs<86400?Math.floor(secs/3600)+'h':new Date(ms).toLocaleDateString(undefined,{month:'short',day:'numeric'});
 };
 function sidebar(show){
  $('#agentDrawer').classList.toggle('open',show);
  $('#agentDrawer').inert=!show||$('#drawer').classList.contains('open');
  $('#agentShade').hidden=!show||wide();
  document.body.classList.toggle('agentPinned',show&&wide());
  $('#hamburger').setAttribute('aria-expanded',String(show));
  if(show&&connected&&Date.now()>nextList)refreshList();
 }
 function layer(above){
  $('#agentDrawer').inert=above||!opened();
  $('#workspace').inert=above;
  $('#hamburger').setAttribute('aria-expanded',String(above||opened()));
 }
 function leave(){
  generation++;viewSeq++;listSeq++;clearTimeout(timer);working=false;
  sidebar(false);$('#agentMeters').hidden=true;$('#workspace').inert=false;
  $('#hamburger').setAttribute('aria-controls','drawer');
  $('#hamburger').setAttribute('aria-label','Open menu');
 }
 function problem(message=''){
  if(!hasPage())return;
  $('#agentError').hidden=!message;$('#agentError span').textContent=message;
  $('#agentLink').textContent=message||(config.gated?'Shared PC queue · OpenCode':config.gated===false?'OpenCode connected · native GPU gate inactive':'OpenCode · PC connection');
 }
 function connection(ok){
  if(!hasPage())return;
  if(ok&&scope!==hostID()){leave();render();sidebar(true);return;}
  if(ok){nextList=0;wake();}else{
   generation++;viewSeq++;listSeq++;clearTimeout(timer);
   problem('Connect to the PC to use OpenCode.');
  }
  buttons();
 }
 function buttons(){
  if(!hasPage())return;
  $('#agentSubmit').disabled=working||!connected||!$('#agentText').value.trim();
  $('#agentSubmit').setAttribute('aria-label',running()?'Queue message':'Send message');
  $('#agentTimers').disabled=$('#agentNew').disabled=!connected;
 }
 function drawList(){
  const el=$('#agentList'),active=new Set(config.active||[]),pending=config.jobs||[];
  const html=list.map(s=>{
   const job=pending.find(j=>j.session===s.id),busy=active.has(s.id)||job;
   return `<button data-agent-session="${esc(s.id)}" class="${s.id===sid?'chosen':''}" aria-current="${s.id===sid}">
     <span><strong>${esc(metaText(s))}</strong><small>${esc(s.directory?.split(/[\\/]/).pop()||'PC')}</small></span>
     <small>${busy?job?.status==='pending'?'Queued':'<i class="spinner"></i>':when(s.time.updated)}</small></button>`;
  }).join('')+(!list.length?`<p>${connected?'No matching sessions':'Connect to the PC to see sessions.'}</p>`:'')+
   (cursor?'<button id="agentMore">More sessions</button>':'');
  if(el.dataset.signature===html)return;
  const y=el.scrollTop;el.innerHTML=html;el.dataset.signature=html;el.scrollTop=y;
 }
 async function refreshList(more=false){
  if(!hasPage()||!connected)return;
  const token=++listSeq;
  nextList=Date.now()+10000;
  try{
   const data=await rpc('sessions',{archived,search,cursor:more?cursor:null});
   if(token!==listSeq||!hasPage())return;
   config=data;
   list=more?[...list,...data.sessions]:data.sessions;
   cursor=data.cursor||null;
   problem();drawList();meters();buttons();
   if(!data.gated)$('#agentLink').textContent='OpenCode connected · restart OpenCode to activate the shared queue.';
   if(!sid&&!search&&!archived&&list.length)select(list[0].id,false);
  }catch(e){if(token===listSeq)problem(e.message);}
 }
 function select(id,close=true){
  if(close&&!wide())sidebar(false);
  if(id!==sid||!last){
   sid=id;last=null;older=null;revision='';known={};viewSeq++;
   $('#agentStream').innerHTML='<div class="agentEmpty"><i class="spinner"></i></div>';
   $('#agentPending').replaceChildren();$('#agentQuestions').replaceChildren();delete $('#agentQuestions').dataset.key;$('#agentOlder').hidden=true;
   $('#agentText').value=drafts.get(sid)||'';resize();drawList();meters();
   $('#agentTitle').textContent=list.find(s=>s.id===sid)?.title||'OpenCode';
  }
  wake();
 }
 async function openJob(id){
  try{
   const data=await rpc('open',{id});
   if(page!=='agent')navigate('agent');else drawer(false);
   select(data.session);
  }catch(e){toast(e.message);}
 }
 function meters(){
  if(!hasPage())return;
  const stats=last?.stats||{rate:0,used:0,limit:0},ring=$('#agentContext');
  const summary=stats.used.toLocaleString()+' / '+(stats.limit?stats.limit.toLocaleString():'unknown')+' tokens';
  ring.title=summary;ring.setAttribute('aria-label',summary);
  ring.style.setProperty('--used',Math.min(100,stats.limit?100*stats.used/stats.limit:0)+'%');
  $('span',ring).textContent=short(stats.used);
  $('#agentRate').textContent=(stats.live?'~':'')+(stats.rate?stats.rate.toFixed(1):'—')+' tok/s';
  $('#agentRate').title=stats.live?'Estimated over the last 10 seconds':'Last turn, excluding tools';
  $('#agentQueue span').textContent=last?.queueCount??config.queueCount??0;
  const j=last?.jobs?.find(j=>j.session===sid);
  $('#agentStatus').textContent=j?.stage||(last?.busy?'Working…':last?.session?.directory||'');
  $('#agentStop').hidden=!j||(!j.mine&&!window.Desktop);
  $('#agentStop').dataset.job=j?.id||'';
  const m=last?.session?.model;
  $('#agentModel').textContent=config.models?.find(x=>x.id===m?.id&&x.providerID===m.providerID)?.name||m?.id||'Default model';
  $('#agentMode').textContent=last?.session?.agent||'Agent';
  $('#agentModel').disabled=$('#agentMode').disabled=!sid||!!running();
  buttons();
 }
 function prose(text){
  // Render only escaped text. Tool output and model text cannot create WebView controls or links.
  return esc(text).split(/```[^\n]*\n|```/).map((s,i)=>i%2?'<pre>'+s+'</pre>':s.replace(/\*\*([^*\n]+)\*\*/g,'<b>$1</b>').replace(/`([^`\n]+)`/g,'<code>$1</code>')).join('');
 }
 function message(m){
  if(m.type==='idle')return m.outcome==='succeeded'?'':`<div class="agentEvent" data-mid="${esc(m.id)}">${esc(m.outcome)}</div>`;
  const parts=(m.parts||[]).map(p=>p.type==='text'?prose(p.text):`<details class="agentTool"><summary><b>${esc(p.name)}</b><small>${esc(p.status)}</small></summary><pre>${esc(p.input)}\n${esc(p.output)}</pre></details>`).join('');
  const content=prose(m.text||'')+parts+(m.files||[]).map(f=>'📎 '+esc(f)).join(' ')+(m.error?'<div class="agentFail">'+esc(m.error)+'</div>':'');
  if(!content)return '';
  return `<div class="agentMessage ${m.type==='user'?'fromUser':m.type==='assistant'?'fromAgent':'agentEvent'}" data-mid="${esc(m.id)}">${content}</div>`;
 }
 function showMessages(data,prepend=false){
  const el=$('#agentStream'),before=el.scrollHeight,wasEnd=before-el.scrollTop-el.clientHeight<85;
  const initial=data.reset||!!$('.agentEmpty',el);if(initial)el.replaceChildren();
  const existing=new Map($$('[data-mid]',el).map(n=>[n.dataset.mid,n]));
  if(prepend||!existing.size)older=data.cursor||null;
  let first=el.firstChild;
  for(const m of data.messages){
   const html=message(m);if(!html)continue;
   const node=existing.get(m.id);
   if(node){
    if(node.source===html)continue;
    const opened=$$('details',node).map(d=>d.open);
    node.outerHTML=html;
    const fresh=$('[data-mid="'+CSS.escape(m.id)+'"]',el);
    fresh.source=html;$$('details',fresh).forEach((d,i)=>d.open=!!opened[i]);
   }else{
    const tpl=document.createElement('template');tpl.innerHTML=html;
    const item=tpl.content.firstElementChild;item.source=html;el.insertBefore(item,prepend?first:null);
   }
  }
  $('#agentOlder').hidden=!older;
  if(!el.childElementCount)el.innerHTML='<div class="agentEmpty"><strong>What would you like to work on?</strong><small>OpenCode runs on your PC.</small></div>';
  if(prepend)el.scrollTop+=el.scrollHeight-before;
  else if(wasEnd||initial)el.scrollTop=el.scrollHeight;
 }
 function questions(data){
  const host=$('#agentQuestions'),key=JSON.stringify([data.permissions,data.forms]);
  if(host.dataset.key===key)return;
  host.dataset.key=key;
  host.innerHTML=data.permissions.map(p=>`<div><b>${esc(p.action)}</b><p>${esc(p.message||'')} ${esc(p.resources.join(', '))}</p>
    <button data-allow="${esc(p.id)}" value="once">Allow once</button> <button data-allow="${esc(p.id)}" value="reject">Reject</button></div>`).join('')+
   data.forms.map(f=>`<form data-form="${esc(f.id)}"><strong>${esc(f.title)}</strong>${f.fields.map(field).join('')}<button>Submit answer</button></form>`).join('');
  for(const b of $$('[data-allow]',host))b.onclick=()=>act('permission',{id:b.dataset.allow,decision:b.value});
  for(const form of $$('form',host))form.onsubmit=e=>{
   e.preventDefault();const answer={},values=new FormData(form);
   for(const f of data.forms.find(x=>x.id===form.dataset.form).fields){
    const v=values.get(f.key);if(v===null&&f.type!=='boolean')continue;
    answer[f.key]=f.type==='boolean'?!!v:f.type==='multiselect'?values.getAll(f.key):['integer','number'].includes(f.type)?Number(v):v;
   }
   act('form',{id:form.dataset.form,answer});
  };
 }
 function field(f){
  if(f.hidden)return '';
  if(f.type==='external')return '<p>Finish this step in OpenCode on the PC.</p>';
  const attrs=`name="${esc(f.key)}" ${f.required&&f.type!=='boolean'?'required':''}`;
  const control=f.options?`<select ${attrs} ${f.type==='multiselect'?'multiple':''}>${f.options.map(o=>`<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('')}</select>`:
   `<input ${attrs} type="${f.type==='boolean'?'checkbox':['integer','number'].includes(f.type)?'number':'text'}" placeholder="${esc(f.placeholder)}">`;
  return `<label>${esc(f.title||f.key)}<small>${esc(f.description)}</small>${control}</label>`;
 }
 async function refresh(){
  if(!hasPage()||!sid||!connected)return;
  const token=++viewSeq;
  try{
   const data=await rpc('view',{session:sid,revision,known});
   if(token!==viewSeq||!hasPage())return;
   if(data.unchanged){problem();return;}
   if(data.session){
    revision=data.revision||'';known=data.versions||{};
    last=data;$('#agentTitle').textContent=metaText(data.session);
    showMessages(data);questions(data);
    const unsent=data.jobs.filter(j=>j.session===sid&&j.text&&!data.inbox.some(i=>i.text===j.text));
    $('#agentPending').innerHTML=[...data.inbox,...unsent].map(j=>`<div><small>Queued</small> ${esc(j.text)} ${j.mine||window.Desktop&&j.stage?`<button data-drop="${esc(j.id)}">Cancel</button>`:''}</div>`).join('');
    for(const b of $$('[data-drop]'))b.onclick=()=>cancel(b.dataset.drop);
    meters();problem();
   }
  }catch(e){if(token===viewSeq)problem(e.message);}
 }
 function wake(){
  clearTimeout(timer);const token=++generation;
  async function tick(){
   if(token!==generation||!hasPage())return;
   if(connected&&!document.hidden){
    if(Date.now()>nextList&&(opened()||!sid)&&(!nextList||list.length<=50))refreshList();
    await refresh();
   }
   if(token===generation&&hasPage())timer=setTimeout(tick,running()?750:3200);
  }
  tick();
 }
 async function act(action,data={}){
  try{await rpc(action,{session:sid,...data});nextList=0;wake();return true;}
  catch(e){toast(e.message);return false;}
 }
 async function cancel(id){
  if(!id)return;
  try{await api('stop',{batch:id});wake();poll();}catch(e){toast(e.message);}
 }
 function resize(){
  const input=$('#agentText');input.style.height='auto';input.style.height=Math.min(input.scrollHeight+3,180)+'px';buttons();
 }
 async function send(){
  if(working||!connected)return;
  const input=$('#agentText'),text=input.value,id=sid,pc=scope;
  if(!text.trim())return;
  if(!id){newSession();return;}
  let receipt=receipts.get(id);
  if(receipt?.text!==text){receipt={text,id:crypto.randomUUID(),session:id};receipts.set(id,receipt);}
  working=true;buttons();$('#agentStatus').textContent='Sending to PC…';
  try{
   await rpc('send',receipt);
   if(scope!==pc)return;
   receipts.delete(id);if(drafts.get(id)===text)drafts.delete(id);
   if(hasPage()&&sid===id&&input.value===text){input.value='';resize();$('#agentStatus').textContent='Queued on PC';}
   nextList=0;wake();poll();
  }catch(e){toast(e.message+' Your draft is kept.');}
  finally{working=false;buttons();}
 }
 function newSession(){
  const choices=[...new Set([last?.session?.directory,config.home,...list.map(s=>s.directory)].filter(Boolean))];
  openModal('New session',`<form class="agentForm" id="newAgentForm"><label>Working folder on PC<input id="agentFolder" list="agentFolders" required value="${esc(choices[0])}"></label>
   <datalist id="agentFolders">${choices.map(x=>`<option value="${esc(x)}"></option>`).join('')}</datalist>
   <label>Agent<select id="newAgentMode"><option value="">OpenCode default</option>${(config.agents||[]).map(a=>`<option value="${esc(a.id)}">${esc(a.name||a.id)}</option>`).join('')}</select></label>
   <button class="green">Start session</button><p role="alert"></p></form>`);
  const form=$('#newAgentForm'),id=crypto.randomUUID();
  form.onsubmit=async e=>{
   e.preventDefault();$('button',form).disabled=true;
   try{
    const s=await rpc('new',{id,directory:$('#agentFolder').value,agent:$('#newAgentMode').value});
    if(!form.isConnected||!hasPage())return;
    closeModal();archived=false;search='';$('#agentFind').value='';$('#agentArchive').setAttribute('aria-pressed','false');
    if(!sid&&$('#agentText').value)drafts.set(s.id,$('#agentText').value);
    list=[s,...list];select(s.id);refreshList();$('#agentText').focus();
   }catch(err){$('p',form).textContent=err.message;$('button',form).disabled=false;}
  };
 }

 async function timers(){
  openModal('Automations','<div id="agentSchedules"><i class="spinner"></i></div>');
  const pane=$('#agentSchedules');
  try{
   const {items}=await rpc('automations');
   pane.innerHTML=(sid?'<button class="green" id="agentSchedule">＋ Schedule a prompt</button>':'')+
    (items.length?items.map(a=>`<section class="agentSchedule"><strong>${esc(a.name)}</strong>
     <small>${esc(a.trigger[a.trigger.type]||a.trigger.type)} · ${esc(a.status)}${a.nextDueAt&&a.status==='active'?' · '+new Date(a.nextDueAt).toLocaleString():''}</small>
     ${a.prompt?`<details><summary>Prompt</summary><p>${esc(a.prompt)}</p></details>`:''}
     ${a.sessionID?`<button data-target="${esc(a.sessionID)}">Open session</button>`:''}
     ${a.status==='done'?'':`<button data-auto="${esc(a.id)}" value="${a.status==='active'?'pause':'resume'}">${a.status==='active'?'Pause':'Resume'}</button>`}</section>`).join(''):'<p>No automations yet.</p>');
   for(const b of $$('[data-target]',pane))b.onclick=()=>{closeModal();select(b.dataset.target);};
   for(const b of $$('[data-auto]',pane))b.onclick=async()=>{b.disabled=true;if(await act(b.value,{id:b.dataset.auto}))timers();else b.disabled=false;};
   if($('#agentSchedule',pane))$('#agentSchedule',pane).onclick=()=>{
    pane.innerHTML=`<form class="agentForm"><strong>${esc($('#agentTitle').textContent)}</strong><label>Name<input required name="name"></label>
    <label>Schedule<select name="kind"><option value="at">Once</option><option value="every">Repeat</option><option value="cron">Cron</option></select></label>
    <label>When<input required name="when" placeholder="in 30 minutes"></label><label>Message<textarea required rows="5" name="text"></textarea></label>
    <button class="green">Create automation</button><p role="alert"></p></form>`;
    const f=$('form',pane);f.elements.kind.onchange=()=>f.elements.when.placeholder={at:'in 30 minutes',every:'2 hours',cron:'0 9 * * 1-5'}[f.elements.kind.value];
    f.onsubmit=async e=>{e.preventDefault();$('button',f).disabled=true;
     try{await rpc('schedule',{session:sid,...Object.fromEntries(new FormData(f))});timers();}
     catch(err){$('p',f).textContent=err.message;$('button',f).disabled=false;}
    };
   };
  }catch(e){pane.textContent=e.message;}
 }
 function options(){
  if(!last)return newSession();
  const s=last.session;
  openModal('Session',`<div class="agentForm"><label>Title<input id="agentName" value="${esc(metaText(s))}"></label>
   <small>${esc(s.directory)}</small><button class="green" id="agentRename">Save title</button>
   <button id="agentArchiveOne" ${running()?'disabled':''}>${s.time.archived?'Restore':'Archive'} session</button></div>`);
  $('#agentRename').onclick=async()=>{if(await act('rename',{title:$('#agentName').value}))closeModal();};
  $('#agentArchiveOne').onclick=async()=>{if(await act('archive',{archived:!s.time.archived})){closeModal();sidebar(true);refreshList();}};
 }
 function choose(kind){
  const models=kind==='model',items=(models?config.models:config.agents)||[];
  openModal(models?'Model':'Agent',`<div class="agentForm">${items.map((item,i)=>`<button data-choice="${i}">${esc(item.name||item.id)} ${models?`<small>${esc(item.providerID)} · ${short(item.limit)}</small>`:''}</button>`).join('')}</div>`);
  for(const b of $$('[data-choice]'))b.onclick=async()=>{
   const item=items[b.dataset.choice];
   if(await act(kind,models?{providerID:item.providerID,id:item.id}:{agent:item.id}))closeModal();
  };
 }
 function render(){
  const pc=hostID();
  if(pc!==scope){scope=pc;sid='';list=[];config={};last=null;drafts.clear();receipts.clear();archived=false;search='';cursor=null;}
  $('#agentMeters').hidden=false;
  $('#hamburger').setAttribute('aria-controls','agentDrawer');$('#hamburger').setAttribute('aria-label','Sessions');
  $('#main').innerHTML=`<div class="agentThread">
    <div class="agentThreadTop"><button id="agentTitle">OpenCode</button><button id="agentEdit" aria-label="Session options">•••</button></div>
    <div id="agentError" hidden><span></span><button>Retry</button></div>
    <button id="agentOlder" hidden>Earlier messages ↑</button>
    <div id="agentStream" role="log" aria-label="Conversation"><div class="agentEmpty"><strong>OpenCode</strong><small>Choose a session or start a new one.</small><button id="agentStart">＋ New session</button></div></div>
    <div id="agentQuestions"></div><div id="agentPending"></div>
    <div class="agentCompose"><div id="agentStatus"></div>
     <div class="agentInput"><textarea rows="2" id="agentText" placeholder="Ask OpenCode…" aria-label="Message OpenCode"></textarea>
     <div class="agentControls"><button id="agentMode">Agent</button><button id="agentModel">Default model</button>
      <button id="agentStop" aria-label="Stop Agent" hidden>■</button><button class="green" id="agentSubmit" aria-label="Send message">↑</button></div></div>
    </div></div>`;
  $('#agentStart').onclick=$('#agentNew').onclick=newSession;
  $('#agentShade').onclick=$('#agentDismiss').onclick=()=>sidebar(false);
  $('#agentBridge').onclick=()=>drawer(true);
  $('#agentQueue').onclick=()=>{
   if(dual()){$('#queueList')?.scrollIntoView({block:'nearest'});poll();return;}
   sidebar(true);drawer(true);
  };
  $('#agentContext').onclick=()=>toast($('#agentContext').title);
  $('#agentList').onclick=e=>{
   const target=e.target.closest('button');
   if(target?.dataset.agentSession)select(target.dataset.agentSession);
   else if(target?.id==='agentMore')refreshList(true);
  };
  $('#agentError button').onclick=()=>{nextList=0;wake();};
  $('#agentArchive').setAttribute('aria-pressed',String(archived));
  $('#agentFind').value=search;$('#agentFind').oninput=e=>{
   search=e.target.value;clearTimeout(refreshList.delay);listSeq++;
   refreshList.delay=setTimeout(()=>refreshList(),220);
  };
  $('#agentArchive').onclick=e=>{archived=!archived;e.currentTarget.setAttribute('aria-pressed',archived);refreshList();};
  $('#agentTimers').onclick=timers;$('#agentEdit').onclick=options;$('#agentTitle').onclick=()=>sidebar(true);
  $('#agentModel').onclick=()=>choose('model');$('#agentMode').onclick=()=>choose('agent');
  $('#agentOlder').onclick=async e=>{
   const id=sid,b=e.currentTarget;b.disabled=true;
   try{const data=await rpc('view',{session:id,cursor:older});if(hasPage()&&id===sid)showMessages(data,true);}
   catch(err){toast(err.message);}finally{b.disabled=false;}
  };
  const entry=$('#agentText');entry.value=drafts.get(sid)||'';
  entry.oninput=()=>{drafts.set(sid,entry.value);resize();};
  entry.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey&&(window.Desktop||e.ctrlKey||e.metaKey)){e.preventDefault();send();}};
  $('#agentSubmit').onclick=send;$('#agentStop').onclick=e=>cancel(e.currentTarget.dataset.job);
  drawList();resize();meters();revision='';known={};nextList=0;
  if(wide())sidebar(true);
  connection(connected);
 }
 dualScreen.addEventListener('change',()=>{
  if(!window.Desktop||!hasPage())return;
  drawer(false);
  if(dual())sidebar(true);
 });
 window.addEventListener('resize',()=>{if(hasPage())sidebar(opened());});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&hasPage()){nextList=0;wake();}});
 document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&hasPage()&&!$('#modal').open&&!$('#drawer').classList.contains('open')&&opened())sidebar(false);
 });
 return {render,leave,connection,openJob,sidebar,layer,dual,isOpen:opened};
})();
