'use strict';
// One OpenCode service and one authoritative PC queue. No provider credentials in WebView storage.
const Agent=(()=>{
 const wide=()=>!!window.Desktop&&matchMedia('(min-width:881px)').matches;
 const dualScreen=matchMedia('(min-width:1140px)');
 const dual=()=>!!window.Desktop&&dualScreen.matches;
 const rpc=(action,data={})=>api('agent/'+action,data);
 const opened=()=>$('#agentDrawer').classList.contains('open');
 const short=n=>n>=1000?(n/1000).toFixed(n>=10000?0:1)+'k':String(n);
 let clock, failures=0, listFlight=null, viewFlight=null, localPreview=null;
 const cacheKey=()=> 'agentDesktopPreview:'+hostID();
 function saveLocalView(data){
  if(!window.Desktop||!Array.isArray(data.messages)||data.session.time?.archived)return;
  if(!data.reset&&!data.messages.length&&localPreview?.session.id===sid&&localPreview.session.title===data.session.title)return;
  const previous=localPreview?.session.id===sid&&!data.reset?localPreview.messages:[];
  const merged=new Map([...previous,...data.messages].map(m=>[m.id,m]));
  const messages=[];
  let size=0;
  for(const m of [...merged.values()].reverse()){
   size+=JSON.stringify(m).length;
   if(size>300000||messages.length>=24)break;
   messages.unshift(m);
  }
  localPreview={session:data.session,messages};
  try{localStorage.setItem(cacheKey(),JSON.stringify(localPreview));}catch{}
 }
 function restoreLocalView(){
  if(!window.Desktop)return;
  try{
   if(!localPreview)localPreview=JSON.parse(localStorage.getItem(cacheKey())||'null');
   if(!list.length&&!archived&&!search)list=JSON.parse(localStorage.getItem(cacheKey()+':list')||'[]');
   if(archived||!localPreview?.session?.id||sid&&sid!==localPreview.session.id)return;
   sid=localPreview.session.id;last=null;
   $('#agentTitle').textContent=metaText(localPreview.session);
   paintMessages({reset:true,messages:localPreview.messages});
   $('#agentStatus').textContent='Refreshing saved conversation…';
  }catch{localPreview=null;}
 }

 let listedQuery=null, briefFirst=true, composing=null;
 const queryKey=()=>JSON.stringify([scope,archived,search]);
 const loadingLabel=()=>window.Desktop?'Loading local sessions\u2026':'Loading sessions\u2026';
 const loadingMarkup=label=>'<span role="status"><i class="spinner" aria-hidden="true"></i> '+label+'</span>';
 function readProblem(e){
  if(/HTTP 503|still (starting|initializing|loading)|temporarily unavailable|NoneType.*iterable/i.test(e.message)){
   problem();$('#agentLink').textContent='Waiting for OpenCode. Retrying automatically\u2026';return;
  }
  problem(e.message);
 }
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
  document.body.classList.toggle('sessionsShown',show);$('#agentDrawer').classList.toggle('open',show);
  $('#agentDrawer').inert=!show||$('#drawer').classList.contains('open');
  $('#agentShade').hidden=!show||wide();
  document.body.classList.toggle('agentPinned',show&&wide());
  $('#hamburger').setAttribute('aria-expanded',String(show));
  if(!nativeSizing&&hasPage())resize();
  if(show&&connected&&Date.now()>nextList)refreshList();
 }
 function layer(above){
  $('#agentDrawer').inert=above||!opened();
  $('#workspace').inert=above;
  $('#hamburger').setAttribute('aria-expanded',String(above||opened()));
 }
 function leave(){
  resetPlayback();
  clearInterval(clock);closeFloats();generation++;viewSeq++;listSeq++;clearTimeout(timer);
  sidebar(false);$('#agentMeters').hidden=true;$('#workspace').inert=false;
  $('#hamburger').setAttribute('aria-controls','drawer');
  $('#hamburger').setAttribute('aria-label','Open menu');
 }
 let healthState=null;
 function health(value){
  const previous=healthState;
  if(value!==undefined)healthState=value;
  const dot=$('#statusDot'),h=healthState;
  const checked=connected&&h,local=checked&&h.router!=='unconfigured';
  const ready=checked&&h.service==='ready'&&(!local||h.router==='ready');
  const label=checked?'OpenCode '+h.service+(local?' · Inkling '+h.router:''):connected?'Checking Agent':'Disconnected';
  const state=!connected?'offline':ready?'ready':!h||[h.service,h.router].some(x=>['starting','checking','retrying'].includes(x))?'checking':'offline';
  const nav=$('[data-nav=agent]');
  nav.dataset.health=state;nav.title=label;
  dot.dataset.health=state;
  dot.title=page==='agent'?label:connected?'Connected':'Disconnected';
  dot.setAttribute('aria-label',dot.title);
  const detail=$('#agentHealth');
  if(detail&&detail.textContent!==label)detail.textContent=label;
  if(hasPage()&&checked&&previous&&previous.service!=='ready'&&h.service==='ready'){
   nextList=0;wake();
  }
  if(hasPage()&&value&&$('#meterDetail'))meters();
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
   problem(window.Desktop?'Waiting for the local ComfyBridge server…':'Connect to the PC to use OpenCode.');
  }
  buttons();
 }
 function buttons(){
  if(!hasPage())return;
  const showStop=!!$('#agentStop').dataset.job&&!$('#agentText').value.trim();
  $('#agentStop').hidden=!showStop;$('#agentSubmit').hidden=showStop;
  $('#agentSubmit').disabled=working||!connected||!$('#agentText').value.trim();
  $('#agentSubmit').setAttribute('aria-label',last?.busy?'Steer or queue message':'Send message');
  $('#agentTimers').disabled=!connected;
  $('#agentNew').disabled=!connected||working;
  if(composing){
   $('#agentSubmit').disabled ||= !config.agents?.length||!config.models?.length;
   $('#agentFolder').disabled=working||!!composing.created;
  }
 }
 function drawList(){
  const el=$('#agentList'),active=new Set(config.active||[]),pending=config.jobs||[];
  const html=list.map(s=>{
   const job=pending.find(j=>j.session===s.id),busy=active.has(s.id)||job;
   return `<div class="sessionRow"><button data-agent-session="${esc(s.id)}" class="${s.id===sid?'chosen':''}" aria-current="${s.id===sid}">
     <span><strong>${esc(metaText(s))}</strong></span>${s.scheduledRun?'<i class="scheduleClock" title="Automation run" aria-label="Automation run"></i>':config.scheduled?.includes(s.id)?'<i class="scheduleClock" title="Scheduled" aria-label="Scheduled"></i>':''}
     <small>${busy?job?.status==='pending'?'Queued':'<i class="spinner"></i>':when(s.time.updated)}</small></button><button class="boxSession" data-box="${esc(s.id)}" aria-label="${archived?'Restore':'Archive'} session" ${busy?'disabled':''}><svg viewBox="0 0 24 24"><path d="M3 4h18v4H3zM5 8v12h14V8M9 12h6"/>${archived?'<path d="m9 17 3-3 3 3"/>':''}</svg></button></div>`;
  }).join('')+(!list.length?`<p>${listedQuery===queryKey()?'No matching sessions':loadingMarkup(loadingLabel())}</p>`:'')+
   (cursor?'<button id="agentMore">More sessions</button>':'');
  if(el.dataset.signature===html)return;
  const y=el.scrollTop;el.setAttribute('aria-busy',String(!list.length&&listedQuery!==queryKey()));el.innerHTML=html;el.dataset.signature=html;el.scrollTop=y;
 }
 async function refreshList(more=false){
  if(!hasPage()||!connected)return;
  const key=JSON.stringify([scope,archived,search,more?cursor:null]);
  if(listFlight?.key===key&&listFlight.token===listSeq)return;
  const token=++listSeq;listFlight={key,token};
  nextList=Date.now()+10000;
  try{
   const data=await rpc('sessions',{archived,search,cursor:more?cursor:null,brief:briefFirst&&!more});
   if(token!==listSeq||!hasPage())return;
   config={...config,...data};listedQuery=queryKey();briefFirst=false;
   const hint=$('#agentStream .agentEmpty small');if(hint&&!sid&&!composing){hint.textContent='Choose a session or start a new one.';$('#agentStart').hidden=false;}
   list=more?[...list,...data.sessions]:data.sessions;
   if(window.Desktop&&!archived&&!search){
    try{localStorage.setItem(cacheKey()+':list',JSON.stringify(list.slice(0,50)));}catch{}
   }
   cursor=data.cursor||null;
   problem();drawList();meters();buttons();
   if(data.gated===false)$('#agentLink').textContent='OpenCode connected · restart OpenCode to activate the shared queue.';
   if(!$('#automationPage')&&!composing&&!sid&&!search&&!archived&&list.length)select(list[0].id,false);
   if(data.brief){listFlight=null;refreshList();}
  }catch(e){if(token===listSeq){nextList=Date.now()+1000;readProblem(e);}}finally{if(listFlight?.token===token)listFlight=null;}
 }
 function select(id,close=true){
  composing=null;$('#agentEdit').hidden=false;$('#agentFolder').hidden=true;
  returnChat();closeFloats();
  if(close&&!wide())sidebar(false);
  if(id!==sid||!last){
   resetPlayback();delete $('#agentStream').dataset.loaded;
   sid=id;last=null;older=null;revision='';known={};viewSeq++;
   $('#agentStream').innerHTML='<div class="agentEmpty">'+loadingMarkup('Loading conversation\u2026')+'</div>';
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
  if(!stats.live||j?.status==='pending')$('#agentStatus').textContent=j?.stage||(last?.busy?'Working…':last?.session?.directory||'');
  $('#agentStop').hidden=!j||(!j.mine&&!window.Desktop);
  $('#agentStop').dataset.job=j&&(j.mine||window.Desktop)?j.id:'';
  updateMeter(stats,j,summary);
  const current=selection(),m=current.model;
  const model=config.models?.find(x=>sameModel(x,m));
  const scheduled=current.agent==='inkling-runner';
  $('#agentModel').textContent=model?.name||m?.id||'Model';
  $('#agentMode').textContent=scheduled?'Scheduled run':agentName(current.agent);
  $('#agentMode').disabled=scheduled||!!composing?.created||(!sid&&!composing)||!!running()||working||!config.agents?.length;
  $('#agentModel').disabled=(!sid&&!composing)||!!running()||working||!config.models?.length;
  $('#agentFolder').hidden=!composing;
  if(composing){
   const path=current.directory||'';
   $('#agentFolder span').textContent=path.split(/[\\/]/).filter(Boolean).pop()||'Folder';
   $('#agentFolder').title=path;
   $('#agentFolder').setAttribute('aria-label','Working folder on PC '+path);
   $('#agentStatus').textContent=working?'Starting session…':path;
  }
  buttons();
 }
 const markdown=window.markdownit({html:false,linkify:false,breaks:true});
 markdown.disable(['image','link','autolink']);
 function prose(text){return text?.trim()?'<div class="agentProse">'+markdown.render(text)+'</div>':'';}
 // One ordered presentation clock for deltas, tool calls and final snapshots.
 // A newer snapshot replaces the target, never the original arrival time.
 const pendingFrames=new Map();
 let playback=0,scrollFrame=0,previousTick=0,credit=0,speed=68,followUntil=0;
 function resetPlayback(){
  cancelAnimationFrame(playback);cancelAnimationFrame(scrollFrame);pendingFrames.clear();
  playback=scrollFrame=previousTick=credit=followUntil=0;speed=68;
 }
 function followEnd(el){
  followUntil=performance.now()+420;
  if(scrollFrame)return;
  let prev=performance.now(),top=el.scrollTop;
  function move(now){
   scrollFrame=0;
   if(!el.isConnected||el.scrollTop<top-2)return;
   const remaining=el.scrollHeight-el.clientHeight-el.scrollTop;
   if(remaining>0){
    el.scrollTop+=Math.max(1,remaining*(1-Math.exp(-Math.min(60,now-prev)/64)));
   }
   top=el.scrollTop;prev=now;
   if(remaining>1||now<followUntil)scrollFrame=requestAnimationFrame(move);
  }
  scrollFrame=requestAnimationFrame(move);
 }
 function rawPart(p){
  return p.type==='text'?p.text||'':[p.input,p.output].filter(Boolean).join('\n');
 }
 function clipPart(p,len){
  const raw=rawPart(p);
  if(len>=raw.length)return p;
  // Do not expose half a surrogate pair at a frame boundary.
  if(len&&/[\uD800-\uDBFF]/.test(raw[len-1]))len++;
  if(p.type==='text')return {...p,text:raw.slice(0,len)};
  const input=p.input||'';
  return {...p,input:input.slice(0,len),output:(p.output||'').slice(0,Math.max(0,len-input.length-(input?1:0)))};
 }
 function streamMessages(data){
  const el=$('#agentStream');
  if(data.reset||!el.dataset.loaded){
   resetPlayback();el.dataset.loaded='1';paintMessages({...data,reset:true});return;
  }
  if(!data.messages.length)return;
  const nodes=new Map($$('[data-mid]',el).map(n=>[n.dataset.mid,n]));
  const now=performance.now();
  for(const m of data.messages){
   const queued=pendingFrames.get(m.id),old=queued?.shown||nodes.get(m.id)?.payload;
   if(JSON.stringify(queued?.m||old)===JSON.stringify(m))continue;
   const parts=m.type==='assistant'?m.parts||[]:[];
   let i=0;
   while(i<parts.length&&old?.parts?.[i]&&JSON.stringify(parts[i])===JSON.stringify(old.parts[i]))i++;
   const prior=old?.parts?.[i],next=parts[i];
   let offset=0;
   if(prior&&next&&prior.type===next.type&&prior.name===next.name){
    const prefix=rawPart(prior);
    // A tool may switch from streamed arguments to normalized JSON.
    offset=rawPart(next).startsWith(prefix)?prefix.length:
      next.type==='tool'?(next.input||'').length:rawPart(next).length;
   }
   const remaining=parts.slice(i).reduce((n,p)=>n+rawPart(p).length+12,0)-offset;
   pendingFrames.set(m.id,{m,parts,i,offset,remaining,shown:old,since:queued?.since??now,pace:Math.max(queued?.pace||0,remaining/2.4)});
  }
  if(!playback){previousTick=now;credit=0;playback=requestAnimationFrame(play);}
 }
 function play(now){
  playback=0;
  if(!hasPage()){resetPlayback();return;}
  const oldest=pendingFrames.values().next().value;
  if(!oldest)return;
  const age=now-oldest.since,dt=Math.max(0,now-previousTick);
  previousTick=now;
  let backlog=0;
  for(const q of pendingFrames.values())backlog+=q.remaining;
  // Ease toward the incoming rate. Reserve headroom for delayed frames.
  const target=Math.max(55,oldest.pace,backlog/.85,backlog*1000/Math.max(100,5200-age));
  speed+=(target-speed)*(1-Math.exp(-dt/(target>speed?130:390)));
  credit+=speed*dt/1000;
  const batch=[];
  for(const [id,q] of pendingFrames){
   if(now-q.since>=5700||document.hidden){
    batch.push(q.m);pendingFrames.delete(id);continue;
   }
   if(q.i<q.parts.length){
    if(credit<1)break;
    const part=q.parts[q.i],length=rawPart(part).length;
    const n=Math.min(length-q.offset,Math.floor(credit));
    credit-=n;q.remaining-=n;q.offset+=n;
    const clipped=clipPart(part,q.offset);
    if(q.offset===length){q.i++;q.offset=0;q.remaining-=12;credit-=Math.min(12,speed*.09);}
    if(q.i<q.parts.length){
     const parts=q.parts.slice(0,q.i);
     if(q.offset)parts.push(clipped);
     q.shown={...q.m,parts,error:null};
     batch.push(q.shown);break;
    }
   }
   batch.push(q.m);pendingFrames.delete(id);
   if(credit<1)break;
  }
  if(batch.length)paintMessages({messages:batch});
  if(pendingFrames.size)playback=requestAnimationFrame(play);
  else speed=68;
 }
 // Preserve the active card, selection and tool scroll position as text grows.
 function patchLive(node,m){
  if(!node||m.type!=='assistant'||node.payload?.parts?.length!==m.parts?.length||
     m.error||node.payload.error||m.text||m.files?.length||!m.parts?.length)return false;
  const i=m.parts.length-1,p=m.parts[i],old=node.payload.parts[i];
  if(p.type!==old.type||p.name!==old.name||p.status!==old.status||
     JSON.stringify(m.parts.slice(0,i))!==JSON.stringify(node.payload.parts.slice(0,i)))return false;
  const target=node.lastView;
  if(!target?.isConnected)return false;
  if(p.type==='tool'){
   const box=target.closest('.toolOutputs')||target;
   const pinned=box.scrollHeight-box.clientHeight-box.scrollTop<12;
   const value=rawPart(p);
   if(target.firstChild?.nodeType===3&&value.startsWith(target.textContent))
    target.firstChild.appendData(value.slice(target.textContent.length));
   else target.textContent=value;
   if(pinned)box.scrollTop=box.scrollHeight;
  }else{
   const tpl=document.createElement('template');tpl.innerHTML=markdown.render(p.text);
   const fresh=tpl.content;
   let j=0;
   while(target.childNodes[j]&&target.childNodes[j].isEqualNode(fresh.childNodes[j]||null))j++;
   // Keep the unfinished paragraph or code block mounted on simple appends.
   const a=target.childNodes[j],b=fresh.childNodes[j];
   if(a?.nodeType===1&&b?.nodeName===a.nodeName&&a.childNodes.length===1&&
      b.childNodes.length===1&&a.firstChild.nodeType===3&&b.firstChild.nodeType===3&&
      b.textContent.startsWith(a.textContent)){
    a.firstChild.appendData(b.textContent.slice(a.textContent.length));j++;
   }
   while(target.childNodes.length>j)target.lastChild.remove();
   while(fresh.childNodes[j])target.append(fresh.childNodes[j]);
  }
  node.payload=m;node.source=null;return true;
 }

 function organize(el,animate){
  const tools=$$('.agentTool',el),tail=tools.at(-1);
  for(const t of tools){
   if(t.dataset.manual)continue;
   if(t===tail)t.open=true;
   else if(t.open&&!t.classList.contains('settle')){
    if(!animate)t.open=false;
    else{t.style.setProperty('--outHeight',$('pre',t).offsetHeight+'px');t.classList.add('settle');setTimeout(()=>{if(!t.dataset.manual)t.open=false;t.classList.remove('settle');},300);}
   }
  }
  // Tool runs span messages. Keep slots for the next incremental patch.
  let run=[],name='';
  function finish(){
   if(run.length>1){
    const first=run[0],last=run.at(-1),group=document.createElement('details');
    const closing=animate&&first.wasExpanded&&first.runOpen==null&&last!==tail;
    group.className='toolRun';group.open=closing||(first.runOpen??(last===tail));
    const title=document.createElement('summary');
    title.textContent=name+' × '+run.length;
    title.onclick=()=>{first.runOpen=!group.open;};
    const list=document.createElement('div');list.className='toolOutputs';
    first.before(group);group.append(title,list);
    group.tools=run;
    run.forEach((t,i)=>{
     const row=document.createElement('section'),label=document.createElement('small');
     label.textContent=(i+1)+' / '+run.length+' · '+$('summary small',t).textContent;
     t.slotMarker=document.createComment('tool');
     if(animate&&!t.wasGrouped&&t===last)row.classList.add('stepIn');
     t.wasGrouped=true;
     t.replaceWith(t.slotMarker);row.append(label,$('pre',t));list.append(row);
    });
    if(group.open)list.scrollTop=first.outputTop??list.scrollHeight;
    if(closing){
     const fold=list.animate([{height:list.offsetHeight+'px',opacity:1},{height:'0px',opacity:0}],
       {duration:280,easing:'cubic-bezier(.3,0,.2,1)'});
     fold.onfinish=()=>{if(first.runOpen==null)group.open=false;};
     title.addEventListener('click',()=>fold.cancel(),{once:true});
    }
    group.ontoggle=()=>{if(group.open&&first.outputTop==null)list.scrollTop=list.scrollHeight;};
   }
   run=[];name='';
  }
  for(const msg of el.children){
   if(!msg.matches('.fromAgent')){finish();continue;}
   for(const n of Array.from(msg.children)){
    if(!n.matches('.agentTool')){finish();continue;}
    const label=$('b',n).textContent.trim();
    if(label!==name)finish();
    name=label;run.push(n);
   }
  }
  finish();
 }
 function unpack(el){
  for(const group of $$('.toolRun',el)){
   const list=$('.toolOutputs',group);
   group.tools[0].wasExpanded=group.open;
   if(group.open)group.tools[0].outputTop=list.scrollHeight-list.clientHeight-list.scrollTop>12?list.scrollTop:null;
   group.tools.forEach((t,i)=>{
    t.append($('pre',list.children[i]));
    t.slotMarker.replaceWith(t);delete t.slotMarker;
   });
   group.remove();
  }
 }
 function message(m){
  if(m.type==='idle')return m.outcome==='succeeded'?'':`<div class="agentEvent" data-mid="${esc(m.id)}">${esc(m.outcome)}</div>`;
  const parts=(m.parts||[]).map(p=>p.type==='text'?prose(p.text):`<details class="agentTool"><summary><b>${esc(p.name)}</b><small>${esc(p.status)}</small></summary><pre>${esc(rawPart(p))}</pre></details>`).join('');
  const content=prose(m.text||'')+parts+(m.files||[]).map(f=>'📎 '+esc(f)).join(' ')+(m.error?'<div class="agentFail">'+esc(m.error)+'</div>':'');
  if(!content)return '';
  return `<div class="agentMessage ${m.type==='user'?'fromUser':m.type==='assistant'?'fromAgent':'agentEvent'}" data-mid="${esc(m.id)}">${content}</div>`;
 }
 function paintMessages(data,prepend=false){
  const el=$('#agentStream'),before=el.scrollHeight,wasEnd=!!scrollFrame||before-el.scrollTop-el.clientHeight<40;
  const initial=data.reset||!!$('.agentEmpty',el);if(initial)el.replaceChildren();
  const existing=new Map($$('[data-mid]',el).map(n=>[n.dataset.mid,n]));
  if(prepend||!existing.size)older=data.cursor||null;
  if(!initial&&!prepend&&data.messages.length){
   const changes=data.messages.filter(m=>!patchLive(existing.get(m.id),m));
   if(!changes.length){if(wasEnd)followEnd(el);return;}
   data={messages:changes};
  }
  if(data.messages.length)unpack(el);
  const animate=!initial&&!prepend&&!data.reset;
  const first=el.firstChild;
  if(!data.messages.length&&!initial&&!prepend)return;
  for(const m of data.messages){
   const html=message(m);if(!html)continue;
   const node=existing.get(m.id);
   if(node){
    if(node.source===html)continue;
    const opened=$$('.agentTool',node).map(d=>[d.open,d.dataset.manual,d.querySelector('small')?.textContent]);
    node.outerHTML=html;
    const fresh=$('[data-mid="'+CSS.escape(m.id)+'"]',el);
    fresh.source=html;fresh.payload=m;$$('.agentTool',fresh).forEach((d,i)=>{
     const prior=$$('.agentTool',node)[i];d.wasExpanded=prior?.wasExpanded;d.wasGrouped=prior?.wasGrouped;d.runOpen=prior?.runOpen;d.outputTop=prior?.outputTop;
     d.open=!!opened[i]?.[0];if(opened[i]?.[1])d.dataset.manual='1';
     if(animate&&!opened[i])d.classList.add('stepIn');
     if(animate&&opened[i]&&opened[i][2]!==$('small',d)?.textContent)d.classList.add('stepDone');
    });
    if(animate&&fresh.childElementCount>node.childElementCount)fresh.lastElementChild?.classList.add('stepIn');
   }else{
    const tpl=document.createElement('template');tpl.innerHTML=html;
    const item=tpl.content.firstElementChild;item.source=html;item.payload=m;el.insertBefore(item,prepend?first:null);
    if(animate)item.classList.add('stepIn');
   }
  }
  if(data.messages.length){
   for(const n of $$('.fromAgent',el)){
    const child=n.lastElementChild,part=n.payload?.parts?.at(-1);
    n.lastView=part?.type==='tool'?child?.querySelector('pre'):part?.text?.trim()&&child?.matches('.agentProse')?child:null;
   }
   organize(el,animate);for(const n of $$('.fromAgent',el))n.hidden=!n.childElementCount;}
  $('#agentOlder').hidden=!older;
  if(!el.childElementCount)el.innerHTML='<div class="agentEmpty"><strong>What would you like to work on?</strong><small>OpenCode runs on your PC.</small></div>';
  if(prepend)el.scrollTop+=el.scrollHeight-before;
  else if(initial)el.scrollTop=el.scrollHeight;
  else if(wasEnd)followEnd(el);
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
  if(viewFlight===viewSeq)return;
  const token=++viewSeq;viewFlight=token;
  try{
   const data=await rpc('view',{session:sid,revision,known});
   if(token!==viewSeq||!hasPage())return;
   failures=0;if(data.unchanged){problem();return;}
   if(data.session){
    data.received=Date.now();revision=data.revision||'';known=data.versions||{};
    last=data;$('#agentTitle').textContent=metaText(data.session);
    saveLocalView(data);streamMessages(data);questions(data);
    const unsent=data.jobs.filter(j=>j.session===sid&&j.text&&!data.inbox.some(i=>i.text===j.text));
    $('#agentPending').innerHTML=[...data.inbox,...unsent].map(j=>`<div><small>Queued</small> ${esc(j.text)} ${j.mine||window.Desktop&&j.stage?`<button data-drop="${esc(j.id)}">Cancel</button>`:''}</div>`).join('');
    for(const b of $$('[data-drop]'))b.onclick=()=>cancel(b.dataset.drop);
    meters();problem();
   }
  }catch(e){if(token===viewSeq&&(!last||++failures>=3))readProblem(e);}finally{if(viewFlight===token)viewFlight=null;}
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
  try{
   const request={session:sid,...data};await rpc(action,request);
   if(action==='archive'&&request.archived&&localPreview?.session.id===request.session){
    localPreview=null;try{localStorage.removeItem(cacheKey());}catch{}
   }
   nextList=0;wake();return true;
  }
  catch(e){toast(e.message);return false;}
 }
 async function cancel(id){
  if(!id)return;
  try{await api('stop',{batch:id});wake();poll();}catch(e){toast(e.message);}
 }
 // Old WebViews need a fresh measurement when a draft changes or its lines rewrap.
 const nativeSizing=CSS.supports('field-sizing','content');
 function resize(){
  if(!nativeSizing){
   const input=$('#agentText');input.style.height='auto';input.style.height=input.scrollHeight+'px';
  }
  buttons();
 }
 const sameModel=(a,b)=>!!a&&!!b&&a.id===b.id&&a.providerID===b.providerID;
 const agentName=id=>id==='inkling-coordinator'?'Inkling':config.agents?.find(a=>a.id===id)?.name||id||'Agent';
 const prefKey=()=> 'agentChoices:'+scope;
 function preferences(){
  try{return JSON.parse(localStorage.getItem(prefKey())||'{}')||{};}catch{return {};}
 }
 function remember(fields){
  try{localStorage.setItem(prefKey(),JSON.stringify({...preferences(),...fields}));}catch{}
 }
 function selection(){
  if(!composing)return {...last?.session,model:last?.session?.model?.id?last.session.model:config.defaultModel};
  const {agent,model,directory}=composing;
  const primary=config.agents?.find(a=>a.id===agent)||config.agents?.[0];
  const available=config.models?.find(m=>sameModel(m,model))||config.models?.find(m=>sameModel(m,config.defaultModel))||config.models?.[0];
  return {agent:primary?.id,model:available&&{providerID:available.providerID,id:available.id},directory:directory||config.home};
 }
 function showDraft(){
  $('#agentTitle').textContent='New session';$('#agentEdit').hidden=true;
  delete $('#agentStream').dataset.loaded;
  $('#agentStream').innerHTML='<div class="agentEmpty"><strong>What would you like to do?</strong></div>';
  $('#agentOlder').hidden=true;$('#agentPending').replaceChildren();$('#agentQuestions').replaceChildren();delete $('#agentQuestions').dataset.key;
 }
 function newSession(){
  if(working)return;
  returnChat();closeFloats();if(!wide())sidebar(false);
  if(!composing){
   const current=last?.session&&!last.session.parentID?last.session:list.find(s=>!s.parentID),saved=preferences();
   composing={id:crypto.randomUUID(),agent:saved.agent||current?.agent,
    model:saved.model||current?.model,directory:saved.directory||current?.directory||config.home};
  }
  resetPlayback();viewSeq++;sid='';last=null;older=null;revision='';known={};
  archived=false;search='';$('#agentFind').value='';$('#agentArchive').setAttribute('aria-pressed','false');
  listSeq++;nextList=0;showDraft();drawList();
  const input=$('#agentText');input.value=drafts.get('')||'';resize();meters();input.focus();wake();
 }
 function chooseFolder(){
  const draft=composing;if(!draft||working)return;
  const current=selection().directory||'';
  const choices=[...new Set([current,config.home,...list.filter(s=>!s.parentID).map(s=>s.directory)].filter(Boolean))].slice(0,12);
  const box=popup($('#agentFolder'),`<form id="agentFolderForm"><label for="agentFolderPath">Working folder on PC</label><div><input id="agentFolderPath" required autocomplete="off" spellcheck="false" value="${esc(current)}"><button type="submit">Use</button></div></form>`+
   choices.map((path,i)=>`<button data-folder="${i}" aria-pressed="${path===current}">${esc(path)}</button>`).join(''));
  function pick(path){
   if(!path.trim()||draft!==composing)return;
   draft.directory=path.trim();remember({directory:draft.directory});box.remove();meters();$('#agentText').focus();
  }
  $('form',box).onsubmit=e=>{e.preventDefault();pick($('input',box).value);};
  for(const b of $$('[data-folder]',box))b.onclick=()=>pick(choices[b.dataset.folder]);
 }
 async function send(delivery='queue'){
  if(working||!connected)return;
  const text=$('#agentText').value,pc=scope;
  if(!text.trim())return;
  if(!sid&&!composing){newSession();if(!config.agents?.length||!config.models?.length)return;}
  const draft=composing,choice=selection();
  closeFloats();
  let id=sid;
  working=true;meters();$('#agentStatus').textContent='Sending to PC…';
  try{
   if(draft){
    // Materialize only on first send. Keep both IDs stable across retries.
    if(!choice.agent||!choice.model)throw Error('Waiting for OpenCode choices.');
    const s=draft.created||await rpc('new',{id:draft.id,directory:choice.directory,agent:choice.agent});
    draft.created=s;
    if(scope!==pc)return;
    if(draft.modelPending||!sameModel(s.model?.id?s.model:config.defaultModel,choice.model)){
     draft.modelPending=true;
     await rpc('model',{session:s.id,...choice.model});
    }
    if(scope!==pc)return;
    id=s.id;remember(choice);
    const remaining=drafts.get('')??text;
    drafts.set(id,remaining);drafts.delete('');
    list=[s,...list.filter(x=>x.id!==id)];
    if(composing===draft){
     composing=null;
     if(hasPage())select(id,false);else sid=id;
    }
   }
   let receipt=receipts.get(id);
   if(receipt?.text!==text||receipt.delivery!==delivery){receipt={text,delivery,id:crypto.randomUUID(),session:id};receipts.set(id,receipt);}
   await rpc('send',receipt);
   if(scope!==pc)return;
   receipts.delete(id);if(drafts.get(id)===text)drafts.delete(id);
   if(hasPage()&&sid===id&&$('#agentText').value===text){$('#agentText').value='';resize();$('#agentStatus').textContent=delivery==='steer'?'Steering current turn':'Queued on PC';}
   nextList=0;wake();poll();
  }catch(e){toast(e.message+' Your draft is kept.');}
  finally{if(pc===scope){working=false;if(hasPage())meters();}}
 }

 async function timers(){
  if(!wide())sidebar(false);closeFloats();
  $('.agentThread').hidden=true;
  $('#automationPage')?.remove();
  $('#main').insertAdjacentHTML('beforeend','<section id="automationPage"><div class="row"><button id="backToChat" aria-label="Back to conversation">‹</button><h2>Automations</h2></div><div id="agentSchedules"><i class="spinner"></i></div></section>');
  $('#backToChat').onclick=returnChat;
  const pane=$('#agentSchedules');
  try{
   const {items}=await rpc('automations');
   if(!pane.isConnected)return;
   config.scheduled=items.map(a=>a.sessionID);drawList();
   pane.innerHTML=(sid?'<button class="green" id="agentSchedule">＋ Schedule a prompt</button>':'')+
    (items.length?items.map(a=>`<section class="agentSchedule"><div class="scheduleHeading"><strong>${esc(a.name)}</strong><span>${esc(a.status)}</span></div>
     <small>${esc(a.trigger[a.trigger.type]||a.trigger.type)}${a.nextDueAt&&a.status==='active'?' · '+new Date(a.nextDueAt).toLocaleString():''}</small>
     ${a.prompt?`<details><summary>Prompt</summary><p>${esc(a.prompt)}</p></details>`:''}
     ${a.sessionID?`<button data-target="${esc(a.sessionID)}">Open session</button>`:''}
     ${a.status==='done'?'':`<button data-auto="${esc(a.id)}" value="${a.status==='active'?'pause':'resume'}">${a.status==='active'?'Pause':'Resume'}</button>`}</section>`).join(''):'<p>No automations yet.</p>');
   for(const b of $$('[data-target]',pane))b.onclick=()=>select(b.dataset.target);
   for(const b of $$('[data-auto]',pane))b.onclick=async()=>{b.disabled=true;if(await act(b.value,{id:b.dataset.auto}))timers();else b.disabled=false;};
   if($('#agentSchedule',pane))$('#agentSchedule',pane).onclick=()=>{
    pane.innerHTML=`<button id="cancelSchedule">‹ All automations</button><form class="agentForm"><strong>${esc($('#agentTitle').textContent)}</strong><label>Name<input required name="name"></label>
    <label>Schedule<select name="kind"><option value="at">Once</option><option value="every">Repeat</option><option value="cron">Cron</option></select></label>
    <label>When<input required name="when" placeholder="in 30 minutes"></label><label>Message<textarea required rows="5" name="text"></textarea></label>
    <button class="green">Create automation</button><p role="alert"></p></form>`;
    $('#cancelSchedule').onclick=timers;const f=$('form',pane);f.elements.kind.onchange=()=>f.elements.when.placeholder={at:'in 30 minutes',every:'2 hours',cron:'0 9 * * 1-5'}[f.elements.kind.value];
    f.onsubmit=async e=>{e.preventDefault();$('button',f).disabled=true;
     try{await rpc('schedule',{session:sid,...Object.fromEntries(new FormData(f))});timers();}
     catch(err){$('p',f).textContent=err.message;$('button',f).disabled=false;}
    };
   };
  }catch(e){pane.textContent=e.message;}
 }
 function returnChat(){
  $('#automationPage')?.remove();if($('.agentThread'))$('.agentThread').hidden=false;
  if(!nativeSizing&&hasPage())resize();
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
 function closeFloats(){ $('#agentFloat')?.remove(); }
 function popup(anchor,html,below=false){
  closeFloats();const box=document.createElement('div');box.id='agentFloat';box.innerHTML=html;
  document.body.append(box);
  const r=anchor.getBoundingClientRect();
  box.style.left=Math.max(8,Math.min(innerWidth-box.offsetWidth-8,below?r.right-box.offsetWidth:r.left))+'px';
  box.style.maxHeight=Math.min(380,Math.max(110,below?innerHeight-r.bottom-16:r.top-16))+'px';
  box.style[below?'top':'bottom']=(below?r.bottom+6:innerHeight-r.top+6)+'px';
  return box;
 }
 document.addEventListener('pointerdown',e=>{if(!e.target.closest('#agentFloat,#agentMeters,#agentSubmit'))closeFloats();},true);
 window.addEventListener('resize',()=>{
  if($('#agentFolderForm')&&composing){
   const r=$('#agentFolder').getBoundingClientRect();
   $('#agentFloat').style.bottom=(innerHeight-r.top+6)+'px';
   $('#agentFloat').style.maxHeight=Math.min(380,Math.max(110,r.top-16))+'px';
  }else closeFloats();
 });
 function submitChoice(){
  if(!last?.busy)return send();
  if($('#agentFloat'))return closeFloats();
  const box=popup($('#agentSubmit'),'<button value="steer">Steer<small>Before the next model call</small></button><button value="queue">Queue<small>After this turn finishes</small></button>');
  for(const b of $$('button',box))b.onclick=()=>{closeFloats();send(b.value);};
 }
 function choose(kind){
  const models=kind==='model',current=selection(),target=models?current.model:current.agent;
  const rank=x=>models?(x.id===target?.id&&x.providerID===target.providerID?0:x.providerID===config.defaultModel?.providerID&&x.id===config.defaultModel?.id?1:x.providerID===target?.providerID||x.providerID==='inkling'?2:3):(x.id===target?0:x.id.includes('inkling')?1:2);
  const items=[...(models?config.models:config.agents)||[]].sort((a,b)=>rank(a)-rank(b)||String(a.providerID||'').localeCompare(b.providerID||'')||a.id.localeCompare(b.id));
  const box=popup($(models?'#agentModel':'#agentMode'),(items.length>6?'<input type="search" aria-label="Filter choices" placeholder="Filter models">':'')+items.map((x,i)=>`<button data-choice="${i}" aria-pressed="${rank(x)===0}">${rank(x)===0?'✓ ':''}${esc(models?x.name||x.id:agentName(x.id))}${models?`<small>${esc(x.providerID)} · ${short(x.limit)} context</small>`:''}</button>`).join(''));
  const buttons=$$('button',box);
  if($('input',box))$('input',box).oninput=e=>buttons.forEach(b=>b.hidden=!b.textContent.toLowerCase().includes(e.target.value.toLowerCase()));
  for(const b of buttons)b.onclick=async()=>{
   const item=items[b.dataset.choice];
   const fields=models?{model:{providerID:item.providerID,id:item.id}}:{agent:item.id};
   if(composing){Object.assign(composing,fields);remember(fields);meters();box.remove();return;}
   if(await act(kind,models?fields.model:fields)){remember(fields);box.remove();}
  };
 }
 function setupMeter(){
  if(!$('#rateButton')){
   $('#agentRate').outerHTML='<button id="rateButton"><span id="phaseLabel"></span><span id="agentRate"></span><span id="turnRate"></span><span id="meterDuration"></span></button>';
  }
  $('#agentContext').onclick=$('#rateButton').onclick=()=>{
   if($('#meterDetail'))return closeFloats();
   popup($('#agentContext'),'<div id="meterDetail"></div>',true);meters();
  };
 }
 function tickClock(){
  if(!hasPage()||!last)return;
  const s=last.stats;
  const ms=(s.live?(s.now||last.received)+Date.now()-last.received:s.ended)-s.started;
  const secs=Math.max(0,Math.floor(ms/1000));
  const clockText=s.started&&Number.isFinite(secs)?Math.floor(secs/60)+':'+String(secs%60).padStart(2,'0'):'';
  for(const n of $$('#meterDuration,.turnClock'))n.textContent=clockText;
 }
 function updateMeter(s,j,summary){
  if(!$('#phaseLabel'))return;
  const phase=j?.status==='pending'?'Queued':j?.status==='cancelling'?'Stopping':s.phase||j?.stage||(s.live?'Working':'Idle');
  const turn=(s.turnRate||0).toFixed(1)+' tok/s';
  $('#phaseLabel').textContent=phase;$('#turnRate').textContent='Turn '+turn;
  const status=$('#agentStatus'),active=s.live&&j?.status!=='pending';
  if(active){
   if(!$('.agentWorking',status))status.innerHTML='<b class="agentWorking">Agent working</b><span class="turnClock"></span><span class="phaseDetail"></span>';
   $('.phaseDetail',status).textContent=phase;
  }
  if($('#meterDetail')){
   const rows=[['OpenCode',healthState?.service||'Unknown'],['Inkling',healthState?.router||'Unknown'],['Status',phase],['Context',summary],['10 seconds',s.live?$('#agentRate').textContent:'—'],['Turn average',turn],['First token',s.ttft!=null?(s.ttft/1000).toFixed(2)+'s':'—'],['Output tokens',s.output??0],['Model steps',s.steps??0],['Cost','$'+(s.cost||0).toFixed(4)]];
   $('#meterDetail').innerHTML=rows.map(([k,v])=>`<div>${k}<b>${esc(v)}</b></div>`).join('')+'<div>Elapsed<b class="turnClock"></b></div>'+(s.partial?'<small>Based on recent steps</small>':'');
  }
  tickClock();
 }
 function render(){
  resetPlayback();
  const pc=hostID();
  listedQuery=null;briefFirst=true;
  if(pc!==scope){working=false;composing=null;localPreview=null;scope=pc;sid='';list=[];config={};last=null;drafts.clear();receipts.clear();archived=false;search='';cursor=null;}
  $('#agentMeters').hidden=false;
  $('#hamburger').setAttribute('aria-controls','agentDrawer');$('#hamburger').setAttribute('aria-label','Sessions');
  $('#main').innerHTML=`<div class="agentThread">
    <div class="agentThreadTop"><button id="agentTitle">OpenCode</button><button id="agentEdit" aria-label="Session options">•••</button></div>
    <div id="agentError" hidden><span></span><button>Retry</button></div>
    <button id="agentOlder" hidden>Earlier messages ↑</button>
    <div id="agentStream" role="log" aria-label="Conversation"><div class="agentEmpty"><strong>OpenCode</strong><small>${loadingMarkup(loadingLabel())}</small><button id="agentStart" hidden>＋ New session</button></div></div>
    <div id="agentQuestions"></div><div id="agentPending"></div>
    <div class="agentCompose"><div id="agentStatus"></div>
     <div class="agentInput"><textarea rows="2" id="agentText" placeholder="Ask OpenCode…" aria-label="Message OpenCode"></textarea>
     <div class="agentControls"><button id="agentMode">Agent</button><button id="agentModel">Model</button>
      <button id="agentFolder" hidden aria-label="Working folder on PC"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg><span></span></button>
      <button id="agentStop" aria-label="Stop Agent" hidden>■</button><button class="green" id="agentSubmit" aria-label="Send message"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 20V4M5 11l7-7 7 7"/></svg></button></div></div>
    </div></div>`;
  $('#agentStream').onclick=e=>{const t=e.target.closest('.agentTool summary');if(t)t.parentNode.dataset.manual='1';};
  $('#agentStart').onclick=$('#agentNew').onclick=newSession;
  $('#agentShade').onclick=$('#agentDismiss').onclick=()=>sidebar(false);
  $('#agentBridge').onclick=()=>drawer(true);
  $('#agentQueue').onclick=()=>{
   if(dual()){$('#queueList')?.scrollIntoView({block:'nearest'});poll();return;}
   sidebar(true);drawer(true);
  };
  setupMeter();
  clearInterval(clock);clock=setInterval(tickClock,1000);
  $('#agentList').onclick=e=>{
   const target=e.target.closest('button');
   if(target?.dataset.box){
    const id=target.dataset.box;target.disabled=true;
    act('archive',{session:id,archived:!archived}).then(ok=>{if(ok)refreshList();else target.disabled=false;});return;
   }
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
  $('#agentFolder').onclick=chooseFolder;
  $('#agentModel').onclick=()=>choose('model');$('#agentMode').onclick=()=>choose('agent');
  $('#agentOlder').onclick=async e=>{
   const id=sid,b=e.currentTarget;b.disabled=true;
   try{const data=await rpc('view',{session:id,cursor:older});if(hasPage()&&id===sid)paintMessages(data,true);}
   catch(err){toast(err.message);}finally{b.disabled=false;}
  };
  if(composing)showDraft();else restoreLocalView();
  const entry=$('#agentText');entry.value=drafts.get(sid)||'';
  entry.oninput=()=>{closeFloats();drafts.set(sid,entry.value);resize();};
  entry.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey&&(window.Desktop||e.ctrlKey||e.metaKey)){e.preventDefault();submitChoice();}};
  $('#agentSubmit').onclick=submitChoice;$('#agentStop').onclick=e=>cancel(e.currentTarget.dataset.job);
  health();drawList();resize();meters();revision='';known={};nextList=0;
  if(window.Desktop&&!connected){nextProbe=0;if(wanted)heartbeat();}
  if(wide())sidebar(true);
  connection(connected);
  if(!last&&localPreview?.session.id===sid)$('#agentStatus').textContent='Refreshing saved conversation…';
 }
 dualScreen.addEventListener('change',()=>{
  if(!window.Desktop||!hasPage())return;
  drawer(false);
  if(dual())sidebar(true);
 });
 window.addEventListener('resize',()=>{if(hasPage())sidebar(opened());});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&hasPage()){nextList=0;wake();}});
 document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&$('#agentFloat')){closeFloats();return;}
  if(e.key==='Escape'&&$('#automationPage')){returnChat();return;}
  if(e.key==='Escape'&&hasPage()&&!$('#modal').open&&!$('#drawer').classList.contains('open')&&opened())sidebar(false);
 });
 return {health,render,leave,connection,openJob,sidebar,layer,dual,isOpen:opened};
})();
