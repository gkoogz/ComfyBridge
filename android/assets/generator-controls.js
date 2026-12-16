'use strict';
const kreaModel='krea2_turbo_bf16.safetensors';
const homofidelisModel='HomoFidelis_Krea2_Turbo_BF16_v1.safetensors';
const imageProfile=model=>catalog?.imageProfiles?.find(profile=>profile.model===model);
const imageFamily=model=>imageProfile(model)?.family||([kreaModel,homofidelisModel].includes(model)?'krea2':'sdxl');
const isKrea=(s=state.settings.image)=>imageFamily(s?.model)==='krea2';
function kreaDefaults(model=kreaModel){return structuredClone(imageProfile(model)?.defaults||{model,width:1024,height:1024,steps:8,cfg:1,sampler:'euler',scheduler:'simple',seed:'1',increment:true,denoise:1,positive:'',negative:'',loras:[],scale:0,batch:1});}
function normalizeImageSettings(s){if(isKrea(s)){Object.assign(s,{steps:8,cfg:1,sampler:'euler',scheduler:'simple',negative:''});delete s.clipSkip;}return s;}
function stashImageSettings(){
 if(!state.settings.image)return;
 (state.imageFamilies??={})[imageFamily(state.settings.image.model)]={settings:structuredClone(state.settings.image),inputs:structuredClone(state.inputs.image||{})};
}
function replaceImageSettings(settings,inputs={}){
 stashImageSettings();state.settings.image=normalizeImageSettings(structuredClone(settings));state.inputs.image=structuredClone(inputs);
}
function selectImageModel(model){
 const old=state.settings.image;if(!old||old.model===model)return;
 if(imageFamily(old.model)!==imageFamily(model)){
  stashImageSettings();const saved=state.imageFamilies[imageFamily(model)];
  state.settings.image=normalizeImageSettings(structuredClone(saved?.settings||(imageFamily(model)==='krea2'?kreaDefaults(model):catalog.defaults.image)));
  state.inputs.image=structuredClone(saved?.inputs||{});promptExpanded={};presetName='';
 }
 state.settings.image.model=model;delete state.settings.image.replayOf;persist('image');
 if(page==='image')renderGenerator();
}
function resourceFamily(item){
 if(item?.family)return item.family;
 const text=[item?.baseModel,item?.encoderFamily,item?.name].filter(Boolean).join(' ').toLowerCase();
 if(/krea[ _-]?2/.test(text))return 'krea2';
 if(/sdxl|sd xl|pony|illustrious|noob|animagine|stable-diffusion-xl/.test(text))return 'sdxl';
 if(/minimax|h3|eros/.test(text))return 'h3';
 if(/wan/.test(text))return 'wan';if(/flux/.test(text))return 'flux';
 if(/sd[ _.-]?1[._ -]|stable.diffusion.v1/.test(text))return 'sd1';
 if(/sd[ _.-]?2[._ -]|stable.diffusion.v2/.test(text))return 'sd2';return '';
}
function resourceAllowed(item,kind){
 if(kind==='image'&&isKrea())return item.kind!=='embeddings'&&resourceFamily(item)==='krea2';
 const source=resourceFamily(item);
 if(source==='krea2')return false;
 const target=kind==='video'?'h3':resourceFamily(listing('checkpoints',state.settings.image?.model))||'sdxl';
 return !source||!target||source===target;
}
function imageModelLabel(name){return imageProfile(name)?.label||(name===kreaModel?'Krea 2 Turbo · BF16':name===homofidelisModel?'HomoFidelis Krea 2 Turbo · BF16':modelLabel('checkpoints',name));}
function kreaSamplingFields(){return '<div class="kreaSettings"><strong>Turbo · 8 steps</strong><small>Euler · simple schedule · guidance off</small><small>These recommended settings are fixed for Krea 2 Turbo.</small></div>';}
const pixelBudget=768*1152;
const stepLimit=kind=>kind==='image'?50:20;
const playTriangle='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5a.75.75 0 0 0-1 .7v15.6a.75.75 0 0 0 1 .7l13-7.9a.7.7 0 0 0 0-1.2Z"/></svg>';
function generationControls(batch){
 return `<div class="generateActions">
  <div class="generateControls">
   <div class="playwrap">
    <button type="button" id="play" class="green"><span class="playFace">${playTriangle}<span id="playLabel">Generate</span></span></button>
    <button type="button" id="batchButton" class="green" aria-label="Choose batch" aria-controls="batchMenu" aria-expanded="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>
    <div class="pop" id="batchMenu" hidden>${[2,4,8,16].map(n=>`<button type="button" data-batch="${n}">${playTriangle}Batch of ${n}</button>`).join('')}</div>
   </div>
   <div class="generationActivity" aria-hidden="true"><span id="runSpinner" class="spinner" hidden></span></div>
   <button type="button" id="stopBatch" class="stop" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>Stop mine</button>
  </div>
  <span class="batchlabel" id="batchLabel">${batch>1?batch+' in batch':'Single generation'}</span>
 </div>`;
}
function setBatchMenu(open){
 const trigger=$('#batchButton');
 if(!trigger)return;
 $('#batchMenu').hidden=!open;
 trigger.setAttribute('aria-expanded',String(open));
}
let promptExpanded={},promptResizeObserver;
function sizePrompt(field,expanded,animate=false){
 const key=field.dataset.setting,button=$('[data-prompt-height="'+key+'"]');
 field=field._embeddingEditor?.active?field._embeddingEditor.root:field;
 promptExpanded[key]=expanded;
 button.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
 button.setAttribute('aria-expanded',String(expanded));
 button.setAttribute('aria-label',(expanded?'Collapse ':'Show all ')+key+' prompt');
 const from=field.getBoundingClientRect().height;
 field._heightAnimation?.cancel();
 field.style.height='118px';
 const height=expanded&&field.clientWidth?Math.max(118,field.scrollHeight+2):118;
 field.style.height=height+'px';
 if(animate&&from&&from!==height&&!matchMedia('(prefers-reduced-motion: reduce)').matches)
  field._heightAnimation=field.animate([{height:from+'px'},{height:height+'px'}],{duration:210,easing:'ease-out'});
}
function bindPromptSizing(){
 promptResizeObserver?.disconnect();
 promptResizeObserver=new ResizeObserver(entries=>{
  for(const {target,contentRect} of entries){
   if(target.dataset.fitWidth!==String(contentRect.width)){
    target.dataset.fitWidth=String(contentRect.width);
    if(promptExpanded[target.dataset.setting])sizePrompt(target,true);
   }
  }
 });
 for(const field of $$('textarea.promptEntry')){
  const key=field.dataset.setting;
  sizePrompt(field,!!promptExpanded[key]);
  field.addEventListener('input',()=>sizePrompt(field,true));
  $('[data-prompt-height="'+key+'"]').onclick=()=>sizePrompt(field,!promptExpanded[key],true);
  $('[data-open-notes="'+key+'"]').onclick=()=>setNoteColumn(true,true);
  promptResizeObserver.observe(field);
  if(field._embeddingEditor){field._embeddingEditor.root.dataset.setting=key;promptResizeObserver.observe(field._embeddingEditor.root);}
 }
}
const limit=(n,min,max)=>Math.min(max,Math.max(min,n));
function aspect(w,h){
 if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1)return '—';
 let a=w,b=h;while(b){const r=a%b;a=b;b=r;}
 return (w/a)+':'+(h/a);
}

function installFold(panel,summarize,{scope=page,defaultClosed}={}){
 if(!panel||panel.classList.contains('foldPanel'))return;
 const heading=panel.firstElementChild;
 const title=heading.matches('h2')?heading:heading.querySelector('h2,label,strong');
 const name=title.textContent.trim(),key='fold:'+scope+':'+name;
 const row=document.createElement('div');row.className='foldHead';
 panel.prepend(row);
 if(title!==heading){for(const child of [...heading.children])if(child!==title)row.append(child);}
 heading.remove();
 const body=document.createElement('div');body.className='foldBody';body.id='fold-'+scope+'-'+name.toLowerCase().replace(/[^a-z]+/g,'-');
 while(row.nextSibling)body.append(row.nextSibling);
 panel.append(body);panel.classList.add('foldPanel');
 const toggle=document.createElement('button');toggle.className='foldToggle';toggle.type='button';
 toggle.textContent=name;toggle.setAttribute('aria-controls',body.id);row.prepend(toggle);
 const summary=document.createElement('div');summary.className='foldSummary';summary.id=body.id+'-summary';
 const note=document.createElement('small');note.className='foldHint';note.id=body.id+'-hint';note.hidden=true;row.append(note);
 row.after(summary);
 let previousSummary;
 panel.refreshFoldSummary=()=>{
  if(!body.hidden)return;
  const value=summarize(name),hint=value?.hint;
  const contents=typeof value==='string'?value:value.content||'';
  note.hidden=!hint;note.textContent=hint||'';
  summary.hidden=!contents;
  toggle.setAttribute('aria-describedby',[hint&&note.id,contents&&summary.id].filter(Boolean).join(' '));
  if(contents!==previousSummary){summary.innerHTML=contents;previousSummary=contents;}
 };
 const apply=closed=>{
  body.hidden=closed;summary.hidden=!closed;
  toggle.setAttribute('aria-expanded',String(!closed));panel.classList.toggle('folded',closed);
  for(const action of row.children)if(action!==toggle&&action!==note&&!action.hasAttribute('data-pinned'))action.hidden=closed;
  if(closed){
   body.querySelector('video')?.pause();
   panel.refreshFoldSummary();
  }else{note.hidden=true;toggle.removeAttribute('aria-describedby');}
 };
 const change=closed=>{apply(closed);localStorage.setItem(key,closed?'1':'0');};
 const saved=localStorage.getItem(key);
 apply(saved===null?(defaultClosed??['PC Queue','LoRAs'].includes(name)):saved==='1');
 toggle.onclick=e=>{e.stopPropagation();change(!body.hidden);};
 panel.addEventListener('click',()=>{if(body.hidden)change(false);});
}

const linkIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 14 4-4m-6 3-1 1a3 3 0 1 0 4 4l3-3a3 3 0 0 0 0-4m2 0 1-1a3 3 0 1 0-4-4l-3 3a3 3 0 0 0 0 4"/></svg>';
function canvasInputs(s,step=1){
 const bounds=isKrea(s)?'min="256" max="2048"':'min="32" max="8192"';
 return '<div class="canvasFields"><label>Width<input type="number" inputmode="numeric" data-setting="width" '+bounds+' step="'+step+'" value="'+s.width+'"></label>'+
 '<button id="linkAspect" type="button" aria-label="Lock aspect ratio">'+linkIcon+'</button>'+
 '<label>Height<input type="number" inputmode="numeric" data-setting="height" '+bounds+' step="'+step+'" value="'+s.height+'"></label></div>'+
 '<div class="ratioLine">Canvas aspect ratio <strong id="canvasRatio"></strong></div>';
}
function bindCanvas(s,step=1){
 const w=$('[data-setting="width"]'),h=$('[data-setting="height"]'),link=$('#linkAspect');
 const slider=$('#textVideoResolution');
 let stops=[];
 function refresh(rebuild=true){const locked=!!s.aspectLock;
  link.setAttribute('aria-pressed',String(locked));link.setAttribute('aria-label',locked?'Unlock aspect ratio':'Lock aspect ratio');
  $('#canvasRatio').textContent=aspect(s.width,s.height)+(locked?' · Locked':'');
  if(slider){
   if(rebuild){
    stops=textCanvasStops(s);
    slider.min=0;slider.max=stops.length-1;slider.step=1;slider.disabled=stops.length<2;
    slider.value=stops.findIndex(([width,height])=>width===s.width&&height===s.height);
    markPixelBudget(slider,stops.findIndex(([width,height])=>width*height>pixelBudget),stops.length);
   }
   slider.setAttribute('aria-valuetext',s.width+' by '+s.height);
   updateVideo(false);
  }
 }
 if(slider)slider.oninput=()=>{
  s.videoSliderRatio??=[s.width,s.height];
  [s.width,s.height]=stops[slider.valueAsNumber];
  w.value=s.width;h.value=s.height;
  refresh(false);persist();
 };
 link.onclick=()=>{s.aspectLock=s.aspectLock?null:[s.width,s.height];if(slider)delete s.videoSliderRatio;refresh();persist();};
 function edit(input,companion,key,other,commit){
  let value=input.valueAsNumber;
  if(!Number.isFinite(value)){if(commit)input.value=s[key];return;}
  const lower=isKrea(s)?256:32,upper=isKrea(s)?2048:8192;
  let min=lower,max=upper,ratio=null;
  if(s.aspectLock){
   const [width,height]=s.aspectLock;ratio=key==='width'?width/height:height/width;
   min=Math.max(min,Math.ceil(lower*ratio-1e-8));max=Math.min(max,Math.floor(upper*ratio+1e-8));
  }
  if(!commit&&(value<min||value>max))return;
  value=limit(Math.round(value/step)*step,Math.ceil(min/step)*step,Math.floor(max/step)*step);
  if(slider&&s[key]!==value)delete s.videoSliderRatio;
  s[key]=value;
  if(commit)input.value=value;
  if(ratio){s[other]=limit(Math.round(value/ratio/step)*step,lower,upper);companion.value=s[other];}
  refresh();persist();
 }
 for(const [input,companion,key,other] of [[w,h,'width','height'],[h,w,'height','width']]){
  input.oninput=()=>edit(input,companion,key,other,false);
  input.onblur=()=>edit(input,companion,key,other,true);
 }
 refresh();
}
function textCanvasStops(s){
 const [w,h]=s.aspectLock||s.videoSliderRatio||[s.width,s.height];
 const short=Math.min(w,h),long=Math.max(w,h);
 let a=long,b=short;
 while(b){const rem=a%b;a=b;b=rem;}
 // Use exact ratios when there are enough sizes below budget. Otherwise use the
 // nearest 32px pair, keeping the same reference ratio throughout a drag.
 const exactWidth=32*w/a,exactHeight=32*h/a;
 const stride=exactWidth*exactHeight*36<=pixelBudget?Math.min(exactWidth,exactHeight):32;
 const choices=[];
 let safe=0,over=0;
 for(let side=stride;side<=8192;side+=stride){
  const other=Math.round(side*long/short/32)*32;
  if(other>8192)break;
  if(side*other<=pixelBudget)safe++;
  else if(++over>Math.max(1,Math.ceil(safe/8)))break;
  choices.push(w<=h?[side,other]:[other,side]);
 }
 if(!choices.some(([width,height])=>width===s.width&&height===s.height))choices.push([s.width,s.height]);
 return choices.sort((left,right)=>left[0]*left[1]-right[0]*right[1]);
}
function markPixelBudget(slider,firstOver,count){
 const percent=firstOver<0?100:limit((firstOver-.5)/Math.max(1,count-1)*100,0,100);
 slider.style.setProperty('--safe-stop',percent+'%');
}
function videoSize(inp,pct){
 const side=n=>Math.max(32,Math.round(n*(1+pct/100)/32)*32);
 return [side(inp.width),side(inp.height)];
}
function videoScaleStops(inp,selected){
 const safe=[],over=[];
 for(let pct=-90;pct<=100;pct++){
  const [w,h]=videoSize(inp,pct);
  if(w>8192||h>8192)continue;
  const entries=w*h<=pixelBudget?safe:over,last=entries[entries.length-1];
  if(last&&last.w===w&&last.h===h){if(pct===0)last.pct=0;continue;}
  entries.push({pct,w,h});
 }
 // Reserve most of the travel for usable resolutions. Keep Original and a
 // restored preset selectable even if their pixel count exceeds the budget.
 const stops=safe.map(x=>x.pct);
 const tail=over.slice(0,Math.max(1,Math.ceil(safe.length/8)));
 stops.push(...tail.map(x=>x.pct));
 for(const pct of [0,selected]){
  const [w,h]=videoSize(inp,pct);
  if(Number.isInteger(pct)&&pct>=-90&&pct<=100&&w<=8192&&h<=8192)stops.push(pct);
 }
 return [...new Set(stops)].sort((a,b)=>a-b);
}
function bindVideoScale(s,inp){
 const slider=$('[data-setting="scale"]'),reset=$('#originalScale');
 if(s.extension){slider.disabled=true;reset.disabled=true;$('#scaleBounds').textContent='Resolution and FPS match the source clip.';return;}
 if(!inp.data){slider.disabled=true;reset.disabled=true;$('#scaleBounds').textContent='Choose a starting image to scale.';return;}
 const stops=videoScaleStops(inp,s.scale),index=stops.indexOf(s.scale);
 if(!stops.length){slider.disabled=true;reset.disabled=true;$('#scaleBounds').textContent='Choose a smaller source to fit the model’s maximum dimensions.';return;}
 slider.min=0;slider.max=stops.length-1;slider.step=1;slider.value=Math.max(0,index);
 const red=stops.findIndex(p=>{const [w,h]=videoSize(inp,p);return w*h>pixelBudget;});
 markPixelBudget(slider,red,stops.length);
 $('#scaleBounds').textContent=stops[0]+'% to '+(stops.at(-1)>0?'+':'')+stops.at(-1)+'%';
 const change=index=>{slider.value=index;s.scale=stops[index];updateVideo(true);persist();};
 slider.oninput=()=>change(+slider.value);
 reset.disabled=!stops.includes(0);
 reset.onclick=()=>change(stops.indexOf(0));
}

function bindSteps(s,maxSteps){
 const typed=$('input[type=number][data-setting=steps]'),range=$('input[type=range][data-setting=steps]');
 typed.oninput=()=>{if(typed.value==='')return;const n=limit(Math.round(typed.valueAsNumber)||1,1,maxSteps);s.steps=n;range.value=n;if(+typed.value!==n)typed.value=n;persist();};
 typed.onblur=()=>{typed.value=s.steps;};
}
let lastTick=-Infinity;
function sliderFeedback(){
 const now=performance.now();if(now-lastTick>=48){lastTick=now;window.Native?.sliderTick?.();}
}
document.addEventListener('input',e=>{
 if(!e.isTrusted||!e.target.matches('#textVideoResolution,#videoSeconds,#main input[type=range][data-setting],#main input[type=range][data-strength]'))return;
 sliderFeedback();
});

// The track surface handles pointers so native touch range jumps cannot compete
// with scrolling. The real range retains keyboard and accessibility semantics.
function bindLoraTouch(slider){
 const surface=slider.parentElement;
 let pointer=null;
 const update=(value,event)=>{
  value=limit(Math.round(value*10)/10,Number(slider.min),Number(slider.max));
  if(value===slider.valueAsNumber)return;
  slider.value=value;slider.dispatchEvent(new Event('input',{bubbles:true}));
  if(event.isTrusted)sliderFeedback();
 };
 surface.addEventListener('pointerdown',event=>{
  if(slider.disabled||event.button>0)return;
  const rect=slider.getBoundingClientRect(),travel=Math.max(1,rect.width-19);
  const min=Number(slider.min),max=Number(slider.max),value=slider.valueAsNumber;
  const thumb=rect.left+9.5+(value-min)/(max-min)*travel,isTouch=event.pointerType==='touch';
  pointer={id:event.pointerId,x:event.clientX,y:event.clientY,value,min,max,travel,
   left:rect.left+9.5,isTouch,handle:Math.abs(event.clientX-thumb)<=24,dragging:!isTouch};
  surface.setPointerCapture(event.pointerId);
  if(!isTouch){event.preventDefault();slider.focus({preventScroll:true});update(min+(event.clientX-pointer.left)/travel*(max-min),event);}
 });
 surface.addEventListener('pointermove',event=>{
  if(!pointer||event.pointerId!==pointer.id)return;
  const dx=event.clientX-pointer.x,dy=event.clientY-pointer.y;
  if(!pointer.dragging){
   if(Math.abs(dy)>8&&Math.abs(dy)>Math.abs(dx)){pointer=null;return;}
   if(!pointer.handle||Math.abs(dx)<8||Math.abs(dx)<Math.abs(dy)*1.3)return;
   pointer.dragging=true;
  }
  update(pointer.isTouch?pointer.value+dx/pointer.travel*(pointer.max-pointer.min):pointer.min+(event.clientX-pointer.left)/pointer.travel*(pointer.max-pointer.min),event);
 });
 const finish=event=>{
  if(!pointer||event.pointerId!==pointer.id)return;
  if(pointer.dragging&&event.type==='pointerup')slider.dispatchEvent(new Event('change',{bubbles:true}));
  pointer=null;
 };
 surface.addEventListener('pointerup',finish);surface.addEventListener('pointercancel',finish);
 surface.addEventListener('lostpointercapture',()=>pointer=null);
}

// Drag only from the grip. Carets remain accessible one-position moves.
function bindLoraReorder(list){
 const container=$('#loras'),workspace=$('#workspace');
 container.querySelectorAll('[data-drag-lora]').forEach(grip=>{
  let drag=null;
  const clean=()=>{container.querySelectorAll('.lora').forEach(row=>{row.classList.remove('draggingLora','loraDropTarget');row.style.transform='';});};
  grip.addEventListener('pointerdown',event=>{
   if(event.button!==0||!event.isPrimary||grip.disabled)return;
   event.preventDefault();event.stopPropagation();
   const from=Number(grip.dataset.dragLora),rows=Array.from(container.querySelectorAll('.lora'));
   drag={id:event.pointerId,from,to:from,y:event.clientY,scroll:workspace.scrollTop,rows,
    centers:rows.map(row=>{const r=row.getBoundingClientRect();return r.top+r.height/2;}),moved:false};
   grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener('pointermove',event=>{
   if(!drag||drag.id!==event.pointerId)return;
   const dy=event.clientY-drag.y+workspace.scrollTop-drag.scroll;
   if(!drag.moved&&Math.abs(dy)<6)return;
   drag.moved=true;clean();
   const row=drag.rows[drag.from];row.classList.add('draggingLora');row.style.transform='translateY('+dy+'px)';
   const center=drag.centers[drag.from]+dy;
   // Stop at any locked entry; optional rows cannot cross a fixed turbo LoRA.
   let first=drag.from,last=drag.from;
   while(first>0&&!list[first-1].locked)first--;
   while(last+1<list.length&&!list[last+1].locked)last++;
   drag.to=drag.from;
   for(let i=first;i<=last;i++)if(Math.abs(drag.centers[i]-center)<Math.abs(drag.centers[drag.to]-center))drag.to=i;
   if(drag.to!==drag.from)drag.rows[drag.to].classList.add('loraDropTarget');
  });
  const finish=event=>{
   if(!drag||drag.id!==event.pointerId)return;
   const d=drag;drag=null;clean();
   if(event.type==='pointerup'&&d.moved&&d.from!==d.to){
    list.splice(d.to,0,list.splice(d.from,1)[0]);persist();renderLoras();
    container.querySelector('[data-drag-lora="'+d.to+'"]').focus({preventScroll:true});
   }
  };
  grip.addEventListener('pointerup',finish);grip.addEventListener('pointercancel',finish);
  grip.addEventListener('lostpointercapture',()=>{drag=null;clean();});
 });
}
