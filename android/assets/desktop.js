'use strict';
// Loaded on both platforms; host capability is injected only by the Windows app.
if(window.Desktop){
 const callbacks=new Map();let serial=0;
 window.desktopCall=(op,args={})=>new Promise((resolve,reject)=>{
  const id=++serial;callbacks.set(id,{resolve,reject});chrome.webview.postMessage({id,op,args});
 });
 chrome.webview.addEventListener('message',({data})=>{const p=callbacks.get(data.id);if(!p)return;callbacks.delete(data.id);data.ok?p.resolve(data.value):p.reject(Error(data.value));});
 const forward=(id,promise)=>promise.then(value=>window.bridgeResult(id,true,value),error=>window.bridgeResult(id,false,error.message));
 window.Native={
  configuration:()=>JSON.stringify(window.desktopConfiguration),
  request:(id,path,method,body)=>forward(id,desktopCall('request',{path,method,body})),
  localMedia:(id,action,value)=>forward(id,desktopCall('local',{action,value:JSON.parse(value)})),
  notificationRoute:()=>'',watchBatch:()=>{},haptic:()=>{},
  copyText:text=>desktopCall('copyText',{text}),
  openListing:url=>desktopCall('openListing',{url}),
  openProfile:url=>desktopCall('openProfile',{url}),
  enableAlerts:()=>toast('Keep the desktop studio open to follow generation progress.')
 };
 document.documentElement.classList.add('desktop');
}
async function initDesktop(){
 if(!window.Desktop)return;
 const powerIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v10M6.4 5.5a9 9 0 1 0 11.2 0"/></svg>';
 page=localStorage.getItem('desktopPage')||'image';if(!['browse','image','video','library','agent'].includes(page))page='image';
 const title=document.createElement('div');title.id='desktopTitle';
 title.innerHTML='<strong>ComfyBridge <small>DESKTOP STUDIO</small></strong><div><button data-window="collapse" title="Collapse to tray panel" aria-label="Collapse to tray panel">&#xE70D;</button><button data-window="minimize" title="Minimize" aria-label="Minimize">&#xE921;</button><button data-window="maximize" title="Maximize" aria-label="Maximize">&#xE922;</button><button data-window="hide" class="desktopClose" title="Hide to tray" aria-label="Close Studio to tray">&#xE8BB;</button></div>';
 document.body.prepend(title);
 title.onpointerdown=e=>{if(e.button===0&&!e.target.closest('button'))desktopCall('drag');};
 const maximize=title.querySelector('[data-window=maximize]');
 function showMaximized(on){
  const label=on?'Restore Down':'Maximize';
  if(maximize.title===label)return;
  maximize.textContent=on?'\uE923':'\uE922';
  maximize.title=label;maximize.setAttribute('aria-label',label);
 }
 title.querySelectorAll('[data-window]').forEach(b=>b.onclick=async()=>{
  if(b===maximize){showMaximized(await desktopCall('maximize'));return;}
  if(profileDirty)await flushProfile();desktopCall(b.dataset.window);
 });
 const layout=document.createElement('div');
 layout.id='desktopFeedLayout';layout.setAttribute('role','group');layout.setAttribute('aria-label','Feed columns');
 function selectColumns(value){
  document.documentElement.dataset.feedColumns=value;
  for(const button of layout.children)button.setAttribute('aria-pressed',String(button.value===value));
  desktopLayoutFeed(document.getElementById('browseFeed'));BrowseLoader.refresh();
 }
 for(const count of ['1','2']){
  const button=document.createElement('button');button.type='button';button.value=count;
  button.title=count==='1'?'One column':'Two columns';button.setAttribute('aria-label',button.title);
  button.innerHTML='<i aria-hidden="true"></i>'.repeat(Number(count));
  button.onclick=()=>{selectColumns(count);localStorage.setItem('desktopFeedColumns',count);};
  layout.append(button);
 }
 selectColumns(localStorage.getItem('desktopFeedColumns')==='1'?'1':'2');document.body.append(layout);
 const left=$('#drawerBridge');left.id='desktopBridge';
 left.innerHTML='<div class="desktopServer"><div class="desktopServerHead"><button id="desktopPower" aria-label="Toggle server power"></button><div><strong id="desktopServerState">Checking server…</strong><small id="desktopPhones"></small></div></div><button id="desktopCivitai" type="button" title="Manage Civitai API key"><i aria-hidden="true"></i><span>Civitai not connected</span></button><label for="desktopAddress">PC address · enter on your phone</label><div class="row"><select id="desktopAddress"></select><button id="desktopCopy" title="Copy address">Copy</button><button id="desktopEdit" title="Edit remote address">✎</button></div><div class="row spread desktopPairRow"><label>Pairing code</label><strong id="desktopCode">—</strong><button id="desktopNewCode">New code</button></div><small id="desktopPairHint"></small><div id="desktopError" role="alert" hidden></div></div>'+machinePulse('LOCAL')+'<div id="queueList"></div>';
 const chatControls=document.createElement('div');chatControls.className='desktopChatControls';chatControls.innerHTML='<label for="desktopChatModel">Local chat model</label><select id="desktopChatModel" aria-label="Local chat model"></select><small id="desktopChatHint">Checking installed models…</small>';
 $('.desktopServer').append(chatControls);
 const setup=document.createElement('button');setup.id='desktopSetup';setup.title='Connection settings';
 setup.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 15.5 12 8.5 19 15.5"/></svg>';
 const foldSetup=folded=>{
  $('.desktopServer').classList.toggle('setupFolded',folded);
  setup.setAttribute('aria-expanded',String(!folded));setup.setAttribute('aria-label',folded?'Show connection settings':'Hide connection settings');
 };
 $('.desktopServerHead').append(setup);foldSetup(localStorage.getItem('setupFolded')==='1');
 setup.onclick=()=>{const folded=setup.getAttribute('aria-expanded')==='true';foldSetup(folded);localStorage.setItem('setupFolded',folded?'1':'0');};
 let chatLoading=false,chatModelChanged=false;
 const refreshChatModels=async()=>{
  if(chatLoading||document.hidden)return;chatLoading=true;
  try{const data=await desktopCall('chatModels'),select=$('#desktopChatModel');
   const choices=data.models||[],signature=JSON.stringify(choices);
   if(select.dataset.models!==signature){select.replaceChildren(...choices.map(m=>new Option(m.name,m.id)));select.dataset.models=signature;}
   select.value=data.selected||'';select.disabled=!choices.length;
   $('#desktopChatHint').classList.toggle('hasError',chatModelChanged||!choices.length);
   if(!chatModelChanged)$('#desktopChatHint').textContent=choices.length?'Loads on demand · releases memory after replying':'Run Setup-Chat.ps1 on this PC to install a model.';
  }catch(e){$('#desktopChatHint').classList.add('hasError');$('#desktopChatHint').textContent=e.message;}finally{chatLoading=false;}
 };
 $('#desktopChatModel').onchange=async()=>{const select=$('#desktopChatModel');select.disabled=true;
  try{await desktopCall('chatSelect',{id:select.value});chatModelChanged=false;}
  catch(e){chatModelChanged=true;$('#desktopChatHint').textContent=e.message;}
  finally{await refreshChatModels();}
 };

 $('#desktopPower').innerHTML=powerIcon;
 initDesktopSidebar();
 initDesktopCarousel();
 initDesktopResults();
 initDesktopMasonry();
 let status,busy=false,refreshing=false,revision=0;
 const paint=s=>{
  if(typeof s.maximized==='boolean')showMaximized(s.maximized);
  status=s;$('#desktopServerState').textContent=s.online?'Server on':'Server off';$('#desktopServerState').className=s.online?'serverOnline':'serverOffline';
  const keyButton=$('#desktopCivitai');keyButton.classList.toggle('connected',!!s.civitaiConnected);keyButton.querySelector('span').textContent=s.civitaiChecking?'Checking Civitai…':s.civitaiConnected?'Civitai connected':'Civitai not connected';
  $('#desktopPhones').textContent=s.phones?s.phones+(s.phones===1?' phone connected':' phones connected'):'No phones connected';
  $('#desktopCode').textContent=s.code;$('#desktopCode').title=s.hint;$('#desktopPairHint').textContent=s.hint;$('#desktopNewCode').disabled=!s.online;
  $('#desktopError').hidden=!s.error;$('#desktopError').textContent=s.error||'';
  $('#desktopPower').classList.toggle('powered',s.online);$('#desktopPower').setAttribute('aria-label',s.online?'Turn server off':'Turn server on');$('#desktopPower').setAttribute('aria-pressed',s.online);
  const select=$('#desktopAddress'),items=JSON.stringify(s.addresses);
  if(select.dataset.items!==items){select.innerHTML=s.addresses.map(a=>'<option>'+esc(a)+'</option>').join('');select.dataset.items=items;select.value=s.address;}
  if(!s.online){wanted=false;if(connected){connection(false);updateBridgeActivity();notice();}}
  else if(!wanted){wanted=true;nextProbe=0;heartbeat();}
 };
 const command=async(op,args={})=>{
  if(busy)return;busy=true;++revision;$('#desktopError').hidden=true;
  $('#desktopPower').disabled=true;
  if(op==='power'){$('#desktopPower').innerHTML='<i class="spinner"></i>';$('#desktopServerState').textContent=args.on?'Starting server…':'Stopping server…';}
  try{const s=await desktopCall(op,args);if(s&&typeof s==='object')paint(s);}
  catch(e){$('#desktopError').hidden=false;$('#desktopError').textContent=e.message;}
  finally{busy=false;$('#desktopPower').disabled=false;$('#desktopPower').innerHTML=powerIcon;}
 };
 $('#desktopPower').onclick=()=>command('power',{on:!status?.online});
 $('#desktopCivitai').onclick=()=>desktopCall('civitaiKey');
 $('#desktopNewCode').onclick=()=>command('code');$('#desktopEdit').onclick=()=>command('address');
 $('#desktopCopy').onclick=()=>command('copy',{address:$('#desktopAddress').value});
 if(window.desktopPreload){
  // Show cached editor state without starting the bridge, polling feeds or fetching media.
  if(page==='image'||page==='video'||page==='agent')render();
  await desktopCall('studioReady');
  document.addEventListener('visibilitychange',()=>{
   if(document.hidden)document.querySelectorAll('video,audio').forEach(media=>media.pause());
  });
 }
 refreshChatModels();setInterval(refreshChatModels,5000);
 await command('status');setInterval(async()=>{
  if(busy||refreshing||document.hidden)return;refreshing=true;const stamp=revision;
  try{const s=await desktopCall('status');if(stamp===revision)paint(s);}catch{/* A user command reports failures in the panel. */}
  finally{refreshing=false;}
 },2000);
 updateBridgeActivity();
}

function desktopTwoColumns(){return document.documentElement.dataset.feedColumns==='2'&&matchMedia('(min-width:1120px)').matches;}
function desktopLayoutFeed(host){
 if(!host)return;
 host.classList.toggle('desktopMasonry',desktopTwoColumns());
 if(!desktopTwoColumns())return;
 const cards=[...host.children].filter(el=>el.matches('.browseTile:not(.cardPending)'));
 const heights=cards.map(card=>card.offsetHeight),ends=[0,0];
 for(let i=0;i<cards.length;i++){
  const col=ends[0]<=ends[1]?0:1,card=cards[i];
  card.style.setProperty('--tile-y',ends[col]+'px');card.style.setProperty('--tile-x',col?'calc(50% + 4px)':'0px');
  ends[col]+=heights[i]+5;
 }
 const bottom=Math.max(...ends);host.style.setProperty('--feed-height',bottom+'px');
 const section=host.closest('.civitaiBrowse');
 if(section)ends.forEach((end,i)=>section.style.setProperty('--drip-offset-'+i,(end-bottom-5)+'px'));
}
function initDesktopMasonry(){
 let host=null;const seen=new Set();
 const resized=new ResizeObserver(()=>desktopLayoutFeed(host));
 function sync(){
  const next=document.getElementById('browseFeed');
  if(next!==host){resized.disconnect();seen.clear();host=next;if(host)resized.observe(host);}
  if(!host)return;
  for(const card of seen)if(card.parentElement!==host){resized.unobserve(card);seen.delete(card);}
  for(const card of host.children)if(card.matches('.browseTile')&&!seen.has(card)){seen.add(card);resized.observe(card);}
  desktopLayoutFeed(host);
 }
 new MutationObserver(changes=>{
  if(host!==document.getElementById('browseFeed')||changes.some(c=>c.target===host))sync();
 }).observe($('#main'),{childList:true,subtree:true});
 matchMedia('(min-width:1120px)').addEventListener('change',()=>{sync();BrowseLoader.refresh();});sync();
}

function initDesktopSidebar(){
 const panel=$('#drawer'),workspace=$('#workspace'),shade=$('#shade');
 const narrow=matchMedia('(max-width:880px)');
 const toggle=document.createElement('button');toggle.id='desktopPanelToggle';toggle.type='button';
 toggle.innerHTML='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="2" y="3" width="16" height="14" rx="2"/><path d="M8 3v14"/></svg>';
 toggle.setAttribute('aria-controls','desktopBridge');panel.prepend(toggle);panel.inert=false;
 for(const item of panel.querySelectorAll('[data-nav]'))item.title=item.lastChild.textContent.trim();
 function setOpen(open){
  // The shared feed pauses behind an open overlay. A persistent desktop rail is not an overlay.
  panel.classList.toggle('open',open);shade.hidden=!open;workspace.inert=open;
  toggle.setAttribute('aria-expanded',String(open));
  toggle.title=open?'Hide bridge panel':'Show bridge panel';toggle.setAttribute('aria-label',toggle.title);
 }
 setOpen(false);toggle.onclick=()=>setOpen(!panel.classList.contains('open'));
 shade.onclick=()=>{if(page==='agent'){drawer(false);return;}setOpen(false);toggle.focus();};
 panel.querySelector('nav').addEventListener('click',e=>{if(page!=='agent'&&e.target.closest('[data-nav]'))setOpen(false);});
 narrow.addEventListener('change',()=>{if(page!=='agent')setOpen(false);});
 document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&panel.classList.contains('open')&&!document.querySelector('dialog[open],.civitaiViewer')){
   e.preventDefault();e.stopImmediatePropagation();if(page==='agent'){drawer(false);return;}setOpen(false);toggle.focus();
  }
 },true);
}

function desktopLibraryFullscreen(view){
 const toggle=document.createElement('button');toggle.id='libraryFullscreen';toggle.type='button';
 $('.viewerTop',view).append(toggle);
 const paint=()=>{
  const on=view.classList.contains('libraryFullscreen');
  toggle.title=on?'Exit full screen':'View full screen';toggle.setAttribute('aria-label',toggle.title);
  toggle.innerHTML=resultIcon(on?'M10 14H4m6 0v6m0-6-7 7M14 10h6m-6 0V4m0 6 7-7':'M4 14v6h6M4 20l6-6M14 4h6v6m0-6-6 6');
 };
 view.toggleFullscreen=on=>{
  view.classList.toggle('libraryFullscreen',on);view.classList.remove('quiet');view.scrollTop=0;paint();
  desktopCall('imageFullscreen',{on}).catch(error=>{
   view.classList.remove('libraryFullscreen');paint();toast(error.message);
  });
 };
 toggle.onclick=()=>view.toggleFullscreen(!view.classList.contains('libraryFullscreen'));
 paint();
}
function initDesktopResults(){
 const main=$('#main');
 document.addEventListener('keydown',e=>{
  const view=$('#viewer.libraryFullscreen');
  if(e.key==='Escape'&&view&&!$('dialog[open]')){
   e.preventDefault();e.stopImmediatePropagation();view.toggleFullscreen(false);
  }
 },true);
 main.addEventListener('wheel',e=>{
  const row=e.target.closest('#carousel,#latestPanel .foldSummary');
  if(!row||e.ctrlKey||e.shiftKey||!e.deltaY||Math.abs(e.deltaX)>=Math.abs(e.deltaY)||row.scrollWidth<=row.clientWidth)return;
  const scale=e.deltaMode===1?32:e.deltaMode===2?row.clientWidth:1;
  e.preventDefault();
  row.scrollLeft+=e.deltaY*scale;
 },{passive:false});

 let peek=null;
 const imageSelector='#result .asset img:is(.original,.watchPixels):not([hidden])';
 function endPeek(){
  if(!peek)return;
  const {dialog,observer}=peek;peek=null;
  observer.disconnect();dialog.close();dialog.remove();
  desktopCall('imageFullscreen',{on:false}).catch(e=>toast(e.message));
 }
 main.addEventListener('pointerdown',e=>{
  const image=e.target.closest(imageSelector);
  if(!image||!image.naturalWidth||peek||e.button!==0||e.pointerType!=='mouse')return;
  e.preventDefault();
  const dialog=document.createElement('dialog'),full=new Image();
  dialog.className='desktopLightbox resultPeek';dialog.setAttribute('aria-label','Full-screen result');
  full.alt=image.alt;full.draggable=false;full.src=image.currentSrc||image.src;
  dialog.append(full);document.body.append(dialog);dialog.showModal();
  // Capture on the stable overlay. The underlying image can be replaced by a live frame or an arrow key.
  const observer=new MutationObserver(()=>{
   const next=$(imageSelector);
   if(next?.src&&next.src!==full.src)full.src=next.src;
  });
  peek={dialog,observer,pointer:e.pointerId};
  observer.observe($('#result'),{subtree:true,childList:true,attributes:true,attributeFilter:['src','hidden']});
  dialog.oncancel=dialog.onlostpointercapture=endPeek;
  dialog.setPointerCapture(e.pointerId);
  desktopCall('imageFullscreen',{on:true}).catch(err=>{if(peek?.dialog===dialog)endPeek();toast(err.message);});
 });
 for(const event of ['pointerup','pointercancel','pointermove'])window.addEventListener(event,e=>{
  if(peek?.pointer===e.pointerId&&(event!=='pointermove'||!(e.buttons&1)))endPeek();
 },true);
 window.addEventListener('blur',endPeek);
 document.addEventListener('visibilitychange',()=>{if(document.hidden)endPeek();});

 document.addEventListener('keydown',e=>{
  if(!['ArrowLeft','ArrowRight'].includes(e.key)||e.defaultPrevented||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.isComposing)return;
  if(e.target.isContentEditable||e.target.closest('input,textarea,select,[role=slider],[role=textbox],video'))return;
  const row=$('#carousel');
  if(!row?.clientWidth||noteColumnOpen||$('#workspace').inert||$('dialog[open]:not(.resultPeek),.civitaiViewer,.pop:not([hidden])'))return;
  const tiles=$$('.thumb',row),index=tiles.findIndex(tile=>tile.getAttribute('aria-current')==='true');
  const tile=tiles[index<0?0:index+(e.key==='ArrowRight'?1:-1)];
  if(!tile)return;
  e.preventDefault();
  tile.click();
  // Only scroll the strip, never the generator page or the notepad.
  const bounds=row.getBoundingClientRect(),rect=tile.getBoundingClientRect();
  if(rect.right>bounds.right)row.scrollLeft+=rect.right-bounds.right;
  else if(rect.left<bounds.left)row.scrollLeft+=rect.left-bounds.left;
 });
}

function initDesktopCarousel(){
 const main=$('#main');let drag=null,swallowClick=null;
 main.addEventListener('dragstart',e=>{if(e.target.closest('.browseCarousel'))e.preventDefault();});
 main.addEventListener('pointerdown',e=>{
  drag=null;swallowClick=null;
  const strip=e.target.closest('.browseCarousel');
  if(e.pointerType!=='mouse'||e.button!==0||!strip||strip.scrollWidth<=strip.clientWidth)return;
  drag={strip,id:e.pointerId,x:e.clientX,y:e.clientY,left:strip.scrollLeft,active:false};
 });
 main.addEventListener('pointermove',e=>{
  if(!drag||e.pointerId!==drag.id)return;
  if(!(e.buttons&1)){drag=null;return;}
  const dx=e.clientX-drag.x;
  if(!drag.active){
   if(Math.abs(e.clientY-drag.y)>8&&Math.abs(e.clientY-drag.y)>Math.abs(dx)){drag=null;return;}
   if(Math.abs(dx)<7)return;
   drag.strip.setPointerCapture(e.pointerId);drag.active=true;swallowClick=drag.strip;
   drag.strip.classList.add('desktopDragging');
  }
  drag.strip.scrollLeft=drag.left-dx;e.preventDefault();
 });
 const finish=()=>{drag?.strip.classList.remove('desktopDragging');drag=null;};
 main.addEventListener('pointerup',finish);main.addEventListener('pointercancel',finish);
 main.addEventListener('lostpointercapture',finish);
 main.addEventListener('click',e=>{
  if(e.detail&&swallowClick?.contains(e.target)){e.preventDefault();e.stopPropagation();}
  swallowClick=null;
 },true);
}

// The desktop pane hosts the same media, metadata and actions as the phone viewer.
function desktopMediaPane(view, closeView){
 const pane=view.el,shade=document.createElement('button');
 shade.type='button';shade.className='desktopMediaShade';shade.setAttribute('aria-label','Close media details');
 pane.before(shade);
 const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
 let animation=null,drag=null,closing=false;
 let lightbox=null;
 function leaveImage(){
  if(!lightbox)return;
  const old=lightbox;lightbox=null;old.close();old.remove();desktopCall('imageFullscreen',{on:false}).catch(e=>toast(e.message));
 }
 const picture=pane.querySelector('.imagePicture'),image=picture?.querySelector('img');
 if(image){
  const toggle=document.createElement('button');toggle.type='button';toggle.className='desktopImageFullscreen';
  toggle.setAttribute('aria-label','View image full screen');toggle.title='View image full screen';
  image.replaceWith(toggle);toggle.append(image);picture.append(toggle);
  toggle.onclick=()=>{
   if(lightbox)return;
   lightbox=document.createElement('dialog');lightbox.className='desktopLightbox';lightbox.setAttribute('aria-label','Full-screen image');
   const full=new Image();full.src=image.currentSrc||image.src;full.alt=image.alt;
   const exit=document.createElement('button');exit.type='button';exit.className='desktopFullscreenExit';exit.setAttribute('aria-label','Exit full screen');exit.title='Exit full screen';
   lightbox.append(full,exit);document.body.append(lightbox);lightbox.showModal();
   exit.onclick=full.onclick=leaveImage;
   lightbox.oncancel=e=>{e.preventDefault();leaveImage();};
   lightbox.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();leaveImage();}};
   desktopCall('imageFullscreen',{on:true}).catch(e=>{leaveImage();toast(e.message);});
  };
 }
 const slide=(from,to,done)=>{
  animation?.cancel();
  if(reduced){done?.();return;}
  animation=pane.animate([{transform:'translateX('+from+')'},{transform:'translateX('+to+')'}],
   {duration:170,easing:'cubic-bezier(.2,.7,.3,1)',fill:'both'});
  animation.onfinish=()=>{animation?.cancel();animation=null;done?.();};
 };
 const dismiss=()=>{
  if(closing)return;closing=true;
  slide(pane.style.transform?'var(--pane-offset)':'0','100%',()=>closeView());
 };
 shade.onclick=dismiss;pane.querySelector('.civitaiClose').onclick=dismiss;
 pane.addEventListener('pointerdown',e=>{
  const control=e.target.closest('button,input,textarea,select,a,.videoTimeline,.promptText');
  if(lightbox||!e.isPrimary||e.button!==0||(control&&!control.classList.contains('desktopImageFullscreen'))||!getSelection().isCollapsed)return;
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,active:false};
 });
 pane.addEventListener('pointermove',e=>{
  if(!drag||e.pointerId!==drag.id)return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if(!drag.active){
   if(Math.abs(dy)>8&&Math.abs(dy)>=dx||!getSelection().isCollapsed){drag=null;return;}
   if(dx<10)return;
   drag.active=true;animation?.cancel();pane.setPointerCapture(e.pointerId);
  }
  pane.style.setProperty('--pane-offset',Math.max(0,dx)+'px');pane.style.transform='translateX(var(--pane-offset))';
  e.preventDefault();
 });
 const finish=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const active=drag.active;drag=null;if(!active)return;
  if(e.type==='pointerup'&&parseFloat(pane.style.getPropertyValue('--pane-offset'))>Math.min(112,pane.clientWidth*.22)){dismiss();return;}
  const from=pane.style.getPropertyValue('--pane-offset');pane.style.transform='';slide(from,'0');
 };
 pane.addEventListener('pointerup',finish);pane.addEventListener('pointercancel',finish);
 shade.onwheel=e=>e.preventDefault();
 slide('100%','0');
 return ()=>{leaveImage();animation?.cancel();shade.remove();};
}
