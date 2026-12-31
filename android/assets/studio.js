'use strict';
const sections=['image','video','prompts'];
let settingsBusy=false,settingsTimer,nextSettings=0,settingsAgain=false,clockEpoch=-1;
function markEdited(section){
 if(!sections.includes(section))return;
 state.sharedClock??={};
 state.sharedClock[section]={stamp:Math.max(Date.now()+(state.pcSkew||0),(state.sharedClock[section]?.stamp||0)+1),device:info().device};
 clearTimeout(settingsTimer);settingsTimer=setTimeout(syncSettings,1800);
}
function sectionData(key){
 return key==='prompts'?state.prompts:{settings:state.settings[key],inputs:state.inputs[key],presets:state.presets[key],...(key==='image'?{families:state.imageFamilies||{}}:{})};
}
async function encodeShared(value,session=epoch){
 return mapState(value,async x=>{
  if(typeof x!=='string'||!x.startsWith('data:image/'))return x;
  let hash=knownInputs.get(x);
  if(!hash){
   const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x));
   hash=Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
   if(session!==epoch)throw Error('PC connection changed');
   if(!(await api('profile-has/'+hash)).exists){
    if(session!==epoch)throw Error('PC connection changed');
    await api('profile-blob/'+hash,{value:x});
   }
   if(session!==epoch)throw Error('PC connection changed');
   if(knownInputs.size>=8)knownInputs.clear();knownInputs.set(x,hash);
  }
  return {bridgeInput:hash};
 });
}
const decodeShared=value=>mapState(value,async x=>x&&typeof x==='object'&&typeof x.bridgeInput==='string'?(await api('profile-blob/'+x.bridgeInput)).value:x);
async function syncSettings(){
 if(!connected||!profileReady||document.hidden)return;
 if(settingsBusy){settingsAgain=true;return;}
 settingsBusy=true;ModelPreviews.pause();nextSettings=Date.now()+600000;
 const session=epoch,updates={};
 try{
  if(clockEpoch!==session){
   const before=Date.now(),pc=await api('studio/time');
   if(session!==epoch)return;
   const skew=Math.round(pc-(before+Date.now())/2),delta=skew-(state.pcSkew||0);
   for(const key of sections){
    const clock=state.sharedClock?.[key];
    if(clock?.device===info().device&&state.sharedAck?.[key]!==clock.stamp)clock.stamp+=delta;
   }
   state.pcSkew=skew;clockEpoch=session;
  }
  const clocks=structuredClone(state.sharedClock||{});
  for(const key of sections){
   if(key!=='prompts'&&!state.settings[key])continue;
   const clock=clocks[key];
   if(!clock||clock.device===info().device&&state.sharedAck?.[key]!==clock.stamp){
    updates[key]={stamp:clock?.stamp||1,value:await encodeShared(structuredClone(sectionData(key)))};
   }
  }
  if(session!==epoch)return;
  const remote=await api('studio/settings',updates);
  let redraw=false;
  for(const key of sections){
   const incoming=remote[key],local=state.sharedClock?.[key];
   if(!incoming||session!==epoch||(local?.stamp||0)!==(clocks[key]?.stamp||0))continue;
   if(local&&local.stamp===incoming.stamp&&local.device===incoming.device){
    (state.sharedAck??={})[key]=incoming.stamp;continue;
   }
   const data=await decodeShared(incoming.value);
   if(session!==epoch||(state.sharedClock?.[key]?.stamp||0)!==(clocks[key]?.stamp||0))continue;
   if(key==='prompts')state.prompts=data;
   else{state.settings[key]=data.settings;state.inputs[key]=data.inputs;state.presets[key]=data.presets;if(key==='image'&&data.families)state.imageFamilies=data.families;}
   (state.sharedClock??={})[key]={stamp:incoming.stamp,device:incoming.device};
   (state.sharedAck??={})[key]=incoming.stamp;redraw||=(page===key||key==='prompts')&&['image','video'].includes(page);
  }
  persist(null);
  if(redraw&&!$('#modal').open)renderGenerator();
 }catch(e){nextSettings=Date.now()+30000;profileMessage('Sync pending · '+e.message);}
 finally{settingsBusy=false;ModelPreviews.wake();if(settingsAgain){settingsAgain=false;clearTimeout(settingsTimer);settingsTimer=setTimeout(syncSettings,200);}}
}

let queueHistory=[],historyOffset=0,historyFailure='';
const queueReceipts=new Map();
let queueProtocol=0,rollingSkip=false,rollingStopAll=false,bridgeCommand=null,queueEtaSeconds=null;
let queueControl=null;
function acceptQueueControl(value){
 if(!value||!queueControl||value.revision>=queueControl.revision)queueControl=value||null;
}
function pauseHint(job){
 if(!queueControl?.paused)return '';
 if(!job||job.status==='pending')return 'Queue paused';
 if(job.kind==='agent'){
  if(queueControl.steering==='failed')return 'Queue paused · Could not reach Agent';
  return queueControl.steering==='sent'?'Queue paused · Halt request sent':'Queue paused · Requesting Agent halt…';
 }
 return 'Pausing after this '+job.kind;
}
function paintQueueControls(){
 const hold=!!queueControl?.paused;
 for(const b of $$('.queuePause')){
  b.hidden=!queueControl;
  b.disabled=!connected||!queueProtocol||!!bridgeCommand;
  b.setAttribute('aria-pressed',String(hold));
  const label=hold?'Resume '+queueControl.waiting:'Pause';
  b.setAttribute('aria-label',hold?'Resume PC queue, '+queueControl.waiting+' waiting':'Pause PC queue');
  b.title=hold?'Resume waiting jobs':'Finish the current render, ask a running Agent to halt and hold waiting jobs';
  if(b.textContent!==label)b.textContent=label;
  b.closest('.historyCard').classList.toggle('queueHeld',hold);
 }
}
async function changeQueuePause(){
 if(!connected||!queueControl||bridgeCommand)return;
 const session=epoch,paused=!queueControl.paused,revision=queueControl.revision;
 bridgeCommand='queue-pause';paintQueueControls();if(dashboardVisible())updateBridgeActivity();
 try{
  const result=await api('queue-pause',{paused,revision});
  if(session!==epoch)return;
  acceptQueueControl(result.queueControl);
  toast(queueControl.paused?pauseHint(queueProgress().job):'Queue resumed');
 }catch(e){if(session===epoch)toast(e.message);}
 finally{
  bridgeCommand=null;
  if(session===epoch){
   paintQueueControls();if(dashboardVisible())updateBridgeActivity();if($('#play'))updateProgress();
   await poll();
  }
 }
}
const liveStatus=s=>['running','pending','cancelling','submitting'].includes(s);
function clockText(seconds){
 seconds=Math.max(0,Math.floor(seconds));
 const min=Math.floor(seconds/60),sec=String(seconds%60).padStart(2,'0');
 return min>=60?Math.floor(min/60)+':'+String(min%60).padStart(2,'0')+':'+sec:min+':'+sec;
}
function elapsed(job){
 if(!job?.started)return liveStatus(job?.status)?'':'Time unavailable';
 const end=job.ended||(liveStatus(job.status)?(Date.now()/1000+historyOffset):null);
 return end===null?'Time unavailable':(job.observed===2?'≈ ':job.observed?'≥ ':'')+clockText(end-job.started);
}
function updateTimers(){
 $$('.jobElapsed').forEach(el=>{const j=queueHistory.find(row=>row.id===el.dataset.clock);el.textContent=elapsed(j);});
 for(const span of $$('#activeTimer,#generatorTimer'))span.textContent=queueTiming();
}
function etaText(seconds){
 return Number.isFinite(seconds)?'≈ '+clockText(Math.ceil(seconds)):'estimating…';
}
function queueTiming(){
 if(!connected)return '';
 const {job,running}=queueProgress();if(!job||queueControl?.paused&&!running)return '';
 if(queueControl?.paused)return pauseHint(job);
 const spent=elapsed(queueHistory.find(j=>j.id===job.id));
 return (spent?'Elapsed '+spent:'Waiting')+(queueProtocol>=17||rollingStopAll?' · Total ETA '+etaText(queueEtaSeconds):'');
}
setInterval(()=>{if(!document.hidden&&($('#generatorQueue')||dashboardVisible()))updateTimers();},1000);
function queuePlaceholder(job,withPreview){
 if(job.kind==='agent')return '<span class="jobThumb agentThumb" aria-label="Agent">⌘</span>';
 const preview=withPreview&&frames.get(job.id)?.url;
 return '<span class="jobThumb">'+(job.kind==='video'?'▷':'▧')+(withPreview?
  '<img class="queuePreview" data-frame-job="'+esc(job.id)+'" '+(preview?'src="'+esc(preview)+'"':'hidden')+' alt="Live generation preview">':'')+'</span>';
}
function localSubmissionRows(items){
 if(window.Desktop)return [];
 const known=new Set(items.map(job=>job.batch));
 const pending=[phoneSubmission,...['image','video'].map(kind=>pendingSubmission(kind))].filter(Boolean);
 const result=[];
 for(const job of pending){
  if(known.has(job.requestId))continue;
  known.add(job.requestId);result.push({...job,sending:phoneSubmission?.requestId===job.requestId});
 }
 return result;
}
function submissionQueueRow(job){
 return '<div class="queueJob queueSubmission" role="status">'+queuePlaceholder(job,false)+
  '<div class="jobInfo"><b>'+esc(job.kind)+(job.count>1?' × '+esc(job.count):'')+'</b><small>'+
  (job.sending?'Sending to PC…':'Awaiting confirmation · tap Generate to retry')+'</small></div>'+
  (job.sending?'<i class="spinner jobSpinner" aria-hidden="true"></i>':'')+'</div>';
}
function queueStatusText(job){
 return queueControl?.paused&&job.status==='pending'?'Paused':job.status;
}
function queueIndicator(job){
 if(queueControl?.paused&&job.status==='pending')return '<span class="queueWait" aria-hidden="true"></span>';
 return job.id===active&&job.status!=='pending'?'<i class="spinner jobSpinner" aria-hidden="true"></i>':'<span class="jobWaiting">'+waitingDots+'</span>';
}
// This is display order only. queueProgress still targets the head of the execution queue.
function queueEntries(){
 const latest=new Map(jobs.map(j=>[j.id,j])),pending=[],finished=[];
 for(const row of queueHistory){
  const status=latest.get(row.id);
  latest.delete(row.id);queueReceipts.delete(row.id);
  const item=liveStatus(row.status)&&status?{...row,...status}:row;
  (liveStatus(item.status)?pending:finished).push(item);
 }
 for(const j of latest.values())if(liveStatus(j.status))pending.push(j);
 for(const [id,j] of queueReceipts){
  if(Date.now()/1000-j.created>120)queueReceipts.delete(id);
  else if(!latest.has(id))pending.push(j);
 }
 pending.sort((a,b)=>b.created-a.created||b.queuePosition-a.queuePosition||b.ordinal-a.ordinal);
 return {pending,finished};
}
function foldedQueue(){
 const {pending,finished}=queueEntries();
 const count=finished.length;
 const history=historyFailure?'History unavailable':count+' in the last 24 hours';
 const local=localSubmissionRows([...pending,...finished]);
 if(!pending.length&&!local.length)return {hint:history,content:'<small>Nothing in queue</small>'};
 return '<div class="foldQueueRows">'+local.map(submissionQueueRow).join('')+pending.map(j=>'<div class="queueJob">'+
  queuePlaceholder(j,imagePreviewProtocol&&j.id===active)+'<div class="jobInfo"><b>'+esc(j.kind)+
  '</b><small>'+esc(queueStatusText(j))+' <span class="jobElapsed" data-clock="'+esc(j.id)+'"></span></small></div>'+
  queueIndicator(j)+'</div>').join('')+'</div><small class="foldQueueCount">'+esc(history)+'</small>';
}
function renderQueue(box=$('#queueList'),offline=false){
 if(!box)return;
 const {pending,finished}=offline?{pending:[],finished:[]}:queueEntries();
 const items=[...pending,...finished];
 const local=localSubmissionRows(items);
 const frameId=imagePreviewProtocol&&!offline?active:null;
 const key=JSON.stringify([offline,active,frameId,queueControl?.paused,local.map(j=>[j.requestId,j.sending]),items.map(j=>[j.id,j.status,j.media,j.media&&media(j.media,true),j.ended,j.checkpointAvailable])]);
 watchFrames();paintQueueControls();
 if(box.dataset.version===key&&box.dataset.failure===historyFailure){$('.historyCard',box)?.refreshFoldSummary?.();if(frameId)paintFrame(frameId);updateTimers();return;}
 if(box.dataset.touching==='1'){updateTimers();return;}
 if(!$('.queueRows',box)){
  box.innerHTML='<section class="card historyCard"><div class="row spread"><strong>PC Queue</strong><small>Last 24 hours</small></div><small class="historyError" role="status" hidden></small><div class="queueRows"></div></section>';
  const sidebar=box.id==='queueList';
  const summary=()=>sidebar&&!connected&&!localSubmissionRows([]).length?{hint:'Offline'}:foldedQueue();
  installFold($('.historyCard',box),summary,sidebar?{scope:'sidebar',defaultClosed:false}:undefined);
  if(sidebar){
   const head=$('.foldHead',box);
   head.insertAdjacentHTML('beforeend','<div id="bridgeCommands" data-pinned></div>');
   $('#bridgeCommands').onclick=e=>e.stopPropagation();
   head.insertAdjacentHTML('afterend',bridgeActivityMarkup());
  }
  const button=document.createElement('button');
  button.className='queuePause';button.dataset.pinned='';button.type='button';
  button.onclick=e=>{e.stopPropagation();changeQueuePause();};
  const head=$('.foldHead',box);
  head.insertBefore(button,$('#bridgeCommands',head));
  paintQueueControls();
  const rows=$('.queueRows',box);
  rows.addEventListener('touchstart',()=>{box.dataset.touching='1';},{passive:true});
  const ended=e=>{
   if(e.touches.length)return;
   delete box.dataset.touching;
   // Let the tap's click reach its original button before replacing any rows.
   setTimeout(()=>{if(box.isConnected)sidebar?updateBridgeActivity():renderQueue(box);},80);
  };
  rows.addEventListener('touchend',ended,{passive:true});
  rows.addEventListener('touchcancel',ended,{passive:true});
 }
 const rows=$('.queueRows',box),scroll=rows.scrollTop;
 box.dataset.version=key;box.dataset.failure=historyFailure;
 const warning=$('.historyError',box);warning.hidden=offline||!historyFailure;warning.textContent=historyFailure;
 rows.innerHTML=local.map(submissionQueueRow).join('')+items.map(j=>{
  const active=liveStatus(j.status),label={complete:'Success',cancelled:'Aborted',error:'Fail'}[j.status]||j.status;
  const cover=j.media&&media(j.media,true);
  return '<div class="queueJob">'+(j.media?'<button class="jobThumb" data-output="'+j.media+'" aria-label="Open result in Library">'+(cover?'<img src="'+cover+'" loading="lazy" alt="">':'▦')+'</button>':queuePlaceholder(j,active&&j.id===frameId))+
   '<div class="jobInfo"><b>'+esc(j.kind)+' <small>'+new Date(j.created*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})+'</small></b><small>'+esc(active?queueStatusText(j):'Finished')+' <span class="jobElapsed" data-clock="'+j.id+'"></span></small></div>'+
   (active?queueIndicator(j):'')+
   (active&&(window.Desktop||j.owner===info().device)?'<button data-cancel="'+j.batch+'" data-kind="'+esc(j.kind)+'">'+(j.kind==='agent'?'Cancel':'Cancel batch')+'</button>':'<small class="outcome '+esc(j.status)+'">'+esc(label)+'</small>')+
   (j.checkpointAvailable?'<button data-resume-checkpoint="'+j.id+'">Resume saved video</button>':'')+
   (j.kind==='agent'?'<button class="jobRecall" data-session-job="'+j.id+'" aria-label="Open Agent session">↗</button>':'<button class="jobRecall" data-replay="'+j.id+'" aria-label="Load this generation in the editor">↗</button>')+'</div>';
 }).join('')+(items.length||local.length?'':offline?'<small>Connect to see the last 24 hours.</small>':'<small>No generations in the last 24 hours.</small>');
 rows.scrollTop=scroll;
 $('.historyCard',box).refreshFoldSummary?.();
 if(frameId)paintFrame(frameId);
 $$('[data-cancel]',box).forEach(b=>b.onclick=()=>stopBatch(b.dataset.cancel,b.dataset.kind));
 $$('[data-resume-checkpoint]',box).forEach(b=>b.onclick=async()=>{
  b.disabled=true;try{await api('resume-checkpoint/'+b.dataset.resumeCheckpoint,{});toast('Resuming the saved video.');}
  catch(e){toast(e.message);}finally{b.disabled=false;}
 });
 $$('[data-output]',box).forEach(b=>b.onclick=async()=>{
  if(!library.find(j=>j.id===b.dataset.output))await syncShelf(true);
  const item=library.find(j=>j.id===b.dataset.output);
  if(!item)return toast('The output is no longer available.');
  navigate('library');archived=!!item.archived;renderLibrary();
  const tile=$('.libraryitem[data-media="'+item.id+'"]');
  if(tile){tile.scrollIntoView({block:'center'});tile.click();}else openMedia(item);
 });
 $$('[data-session-job]',box).forEach(b=>b.onclick=()=>Agent.openJob(b.dataset.sessionJob));
 $$('[data-replay]',box).forEach(b=>b.onclick=()=>restoreGeneration(b.dataset.replay,b));
 updateTimers();
}
async function restoreGeneration(job,button,stillHere=()=>true){
  button.disabled=true;const origin=page,session=epoch;
  try{
   if(!connected)throw Error('Connect to the PC to restore this generation.');
   if(!job)throw Error('This item has no saved generation record.');
   const {kind,settings,inputs}=await api('studio/replay/'+job);
   await resolvePendingSubmission(kind);
   if(inputs.data){const img=await loadImg(inputs.data);inputs.width=img.naturalWidth;inputs.height=img.naturalHeight;}
   for(const key of ['finalFrame','characterReference'])if(inputs[key]?.data){
    const image=await loadImg(inputs[key].data);
    Object.assign(inputs[key],{width:image.naturalWidth,height:image.naturalHeight});
   }
   if(inputs.mask){
    const mask=await loadImg(inputs.mask),canvas=document.createElement('canvas');
    canvas.width=mask.naturalWidth;canvas.height=mask.naturalHeight;
    const ctx=canvas.getContext('2d');ctx.drawImage(mask,0,0);
    const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
    for(let i=0;i<pixels.data.length;i+=4){pixels.data[i+3]=pixels.data[i];pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=255;}
    ctx.putImageData(pixels,0,0);inputs.mask=canvas.toDataURL('image/png');
   }
   if(page!==origin||session!==epoch||!stillHere())return;
     if(settings.operation==='remacri4x'){
      setStartingImage('image',inputs);
      for(const key of ['sourceMedia','sourceOrigin'])if(settings[key])state.settings.image[key]=settings[key];
      persist('image');navigate('image');
      const panel=$('#upload')?.closest('.foldPanel');if(panel?.classList.contains('folded'))$('.foldToggle',panel).click();
      toast('Original source loaded. Tap Upscale 4x (Remacri) to repeat.');return;
     }
   settings.batch=1;
   settings.replayOf=job;
   if(kind==='video' && settings.sound===undefined)settings.sound=false; // older jobs were silent
   if(kind==='image')replaceImageSettings(settings,inputs);else{state.settings[kind]=settings;state.inputs[kind]=inputs;}persist(kind);navigate(kind);
   toast('Generation settings loaded');
  }catch(e){if(page===origin&&stillHere())toast(e.message);}finally{button.disabled=false;}
}
async function refreshHistory(){
 try{
  const h=await api('studio/history');queueHistory=h.jobs;historyOffset=h.now-Date.now()/1000;historyFailure='';rollingSkip=h.supportsRollingSkip===true;
  rollingStopAll=h.supportsStopAll===true;
  if(queueProtocol<17&&rollingStopAll){
   queueEtaSeconds=h.queueEtaSeconds;
   for(const job of jobs)job.etaSeconds=h.eta?.[job.id]??null;
  }
 }
 catch(e){rollingStopAll=false;historyFailure='Queue history unavailable · '+e.message;}
}

function queueProgress(){
 const pending=jobs.filter(j=>liveStatus(j.status)).sort((a,b)=>
  (a.queuePosition??0)-(b.queuePosition??0)||a.created-b.created||a.ordinal-b.ordinal);
 const job=pending.find(j=>j.id===active)||pending.find(j=>j.status!=='pending')||pending[0];
 const running=!!job&&(job.id===active||queueControl?.paused&&job.status!=='pending')&&!(queueControl?.paused&&job.status==='pending');
 const pct=running?Math.max(0,Math.min(99,Math.round(job.progress*100))):0;
 const label=queueControl?.paused&&!running?'Queue paused · '+queueControl.waiting+' waiting':job?'Queue '+(job.queuePosition??job.ordinal)+'/'+(job.queueTotal??job.total)+' · '+(running?job.kind==='agent'?'Agent':pct+'%':'Queued')+
  (!queueControl?.paused&&(queueProtocol>=17||rollingStopAll)?' · ETA '+etaText(job.etaSeconds):''):'Queue empty';
 return {pending,job,running,pct,label};
}
function bridgeActivityMarkup(){
 return '<div id="bridgeActivity" aria-label="Generation progress"><div id="bridgePreview"></div><div class="bridgeDetails"><div class="progress" role="progressbar" aria-label="Current generation" aria-valuemin="0" aria-valuemax="100"><i></i><span></span></div><div class="bridgeStage"><span id="bridgeStage"></span><span id="activeTimer"></span></div></div></div>';
}
function updateBridgeActivity(error=false){
 const queue=$('#queueList');if(!queue)return;
 renderQueue(queue,!connected&&!localSubmissionRows([]).length);
 const panel=$('#bridgeActivity');
 const ready=connected&&queueProtocol>0&&!error;
 const {job,running,pct,label}=queueProgress(),bar=$('.progress',panel);
 const value=ready?pct:0;
 queue.classList.toggle('hasJob',!!(connected&&job));
 panel.hidden=!connected||ready&&!job&&!queueControl?.paused;
 panel.classList.toggle('queueHeld',!!queueControl?.paused);
 // Reuse the decoded frame stream shared by Latest Result and the queue rows.
 const preview=$('#bridgePreview'),live=ready&&running&&job.kind!=='agent'?job:null;
 const previewKey=live?live.id+':'+imagePreviewProtocol:'';
 preview.hidden=!live;
 if(preview.dataset.key!==previewKey){
  preview.dataset.key=previewKey;
  preview.innerHTML=live?queuePlaceholder(live,imagePreviewProtocol):'';
 }
 if(live&&imagePreviewProtocol)bindFrame($('img',preview),live.id);
 $('i',bar).style.width=value+'%';bar.setAttribute('aria-valuenow',value);
 $('span',bar).textContent=!connected?'Disconnected':error?'Queue status unavailable':!ready?'Checking queue…':label;
 const mine=!!(ready&&job&&(window.Desktop||job.owner===info().device));
 $('#bridgeStage').textContent=ready&&job&&(!queueControl?.paused||running)?
  [job.kind,job.current_node||(running?'Preparing workflow':'Waiting in queue'),mine?'':job.kind==='agent'?'OpenCode':'Other phone'].filter(Boolean).join(' · '):'';
 const controls=$('#bridgeCommands');
 // A gesture started on a finished job must not click its successor's controls.
 const key=ready&&job?job.id:'';
 if(controls.dataset.job!==key){
  controls.dataset.job=key;controls.innerHTML='<button data-action="skip">Skip</button><button data-action="stop">Stop batch</button><button data-action="all">Stop all</button>';
  for(const button of controls.children)button.onclick=()=>runBridgeCommand(button.dataset.action,job);
 }
 const stop=$('[data-action=stop]',controls),skip=$('[data-action=skip]',controls);
 stop.textContent=job?.kind==='agent'?'Stop Agent':'Stop batch';
 stop.disabled=!mine||!!bridgeCommand;
 const all=$('[data-action=all]',controls);
 all.disabled=!ready||!job||queueProtocol<17&&!rollingStopAll||!!bridgeCommand;
 all.title=queueProtocol<17&&!rollingStopAll?'Update Windows to beta 28 to stop all batches':'Cancel all queued and running batches from every device';
 const canSkip=queueProtocol>=8||queueProtocol===7&&(job?.kind==='image'||rollingSkip);
 skip.disabled=!mine||!!bridgeCommand||!running||job.status!=='running'||!canSkip;
 updateTimers();
}
async function runBridgeCommand(action,job){
 if(bridgeCommand||!connected||!job)return;
 if(!window.Desktop&&action!=='all'&&job.owner!==info().device)return;
 if(action==='all'&&queueProtocol<17&&!rollingStopAll)return;
 bridgeCommand=job.id;updateBridgeActivity();
 try{
  if(action==='skip'){
   const route=job.kind==='video'&&queueProtocol===7?'studio/rolling-skip':'skip';
   await api(route,{id:job.id});toast('Skipping this '+job.kind);
  }
  else if(action==='all'){await api(queueProtocol>=17?'stop-all':'studio/stop-all',{});toast('Stopping all batches');}
  else{await api('stop',{batch:job.batch});toast(job.kind==='agent'?'Stopping Agent':'Stopping this batch');}
  await poll();
 }catch(e){toast(e.message);}
 finally{bridgeCommand=null;updateBridgeActivity();}
}
