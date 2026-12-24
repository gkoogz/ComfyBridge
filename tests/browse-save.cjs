const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),path=require('node:path'),{execFileSync}=require('node:child_process');

(async()=>{
 const browser=await chromium.launch();
 try{
  const clip=execFileSync(process.env.FFMPEG||'C:/Program Files/Shotcut/ffmpeg.exe',
   ['-nostdin','-v','error','-f','lavfi','-i','color=c=teal:s=160x240:r=12:d=1','-c:v','libx264','-pix_fmt','yuv420p','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1']);
  for(const width of [390,1400]){
   const p=await browser.newPage({viewport:{width,height:850},hasTouch:width===390});
   let sendImage;const fullImage=new Promise(resolve=>{sendImage=resolve;});
   const errors=[],requests=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(7000);
   await p.route('https://bridge.test/**',r=>r.fulfill({path:path.join(__dirname,'../android/assets',new URL(r.request().url()).pathname.slice(1)||'index.html')}));
   await p.route('**/model-preview/**',r=>{
    const url=r.request().url();requests.push(url);
    if(url.endsWith('/thumb'))return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="440"><rect width="300" height="440" fill="teal"/></svg>'});
    if(url.endsWith('/15/full'))return fullImage.then(bytes=>r.fulfill({contentType:'image/jpeg',body:bytes}));
    return r.fulfill({status:503,body:'temporarily unavailable'});
   });
   await p.addInitScript(()=>window.Native={configuration:()=>JSON.stringify({paired:false}),notificationRoute:()=>''});
   await p.goto('https://bridge.test');await p.waitForFunction(()=>typeof openJobAlert==='function');
   await p.evaluate(async({desktop,video})=>{
    heartbeat=poll=syncSettings=()=>{};drawer(false);window.Desktop=desktop;
    if(desktop)document.body.classList.add('desktop');
    window.chunks=[];window.mode='hold';
    Native.localMedia=(n,op,raw)=>{
     const a=JSON.parse(raw);chunks.push({...a,op});
     if(op==='abortBrowseExport')return bridgeResult(n,true,true);
     if(mode==='hold'){window.release=()=>{mode='ok';bridgeResult(n,true,true);};return;}
     if(mode==='fail')return bridgeResult(n,false,'Storage full');
     bridgeResult(n,true,mode!=='cancel');
    };
    const post=(id,type='image')=>({id,credit:'Example',creatorId:'12',type,width:320,height:480,
     path:'model-preview/browse/1/'+id+'/thumb',fullPath:'model-preview/browse/1/'+id+'/full',
     resources:[],parameters:{},tags:[],stats:{},reactions:[]});
    window.posts=[post('11'),post('12','video'),post('13'),post('14','video'),post('15')];
    const c=await caches.open('comfybridge-browse-v1'),canvas=document.createElement('canvas');
    canvas.width=320;canvas.height=480;
    const ctx=canvas.getContext('2d'),data=ctx.createImageData(320,480);
    for(let i=0;i<data.data.length;i+=65536)crypto.getRandomValues(data.data.subarray(i,i+65536));
    ctx.putImageData(data,0,0);window.jpeg=canvas.toDataURL('image/jpeg').split(',')[1];window.png=canvas.toDataURL().split(',')[1];
    for(const [index,bytes] of [[0,png],[1,video],[3,png]]){
     await c.put('/'+posts[index].fullPath,new Response(Uint8Array.from(atob(bytes),ch=>ch.charCodeAt(0)),{headers:{'Content-Type':'application/octet-stream'}}));
    }
    connected=true;
    api=async route=>{
     if(route==='browse/detail/11')return new Promise(resolve=>window.finishDetail=()=>resolve({account:'',item:{...posts[0],detailVersion:2,prompt:'Blue vase'},collections:[]}));
     return {};
    };
    window.showPost=i=>CivitaiBrowser.open(posts[i],i===4?[posts[4]]:posts.slice(0,4));
    showPost(0);
   },{desktop:width>1000,video:clip.toString('base64')});
   const button=p.locator('.viewerDownload');
   await button.waitFor();
   await p.waitForFunction(()=>!document.querySelector('.civitaiViewer').getAnimations().length);
   const aligned=await button.evaluate(b=>{
    const r=b.getBoundingClientRect(),s=b.nextElementSibling.getBoundingClientRect();
    return b.nextElementSibling.classList.contains('viewerCollect')&&Math.abs(r.top-s.top)<1&&r.height===s.height&&Math.abs(r.width-s.width)<1&&s.right<=innerWidth;
   });
   assert(aligned,'Download and bookmark should match');
   await button.click();await p.waitForFunction(()=>typeof release==='function');
   await p.evaluate(()=>finishDetail());
   await p.getByText('Blue vase',{exact:true}).waitFor();
   assert(await button.isDisabled());assert.equal(await button.locator('.spinner').count(),1);
   await p.evaluate(()=>{connected=false;release();});
   await p.waitForSelector('.viewerDownload.saved');
   assert(await p.evaluate(()=>chunks.length>1&&chunks.every(a=>a.format==='png'&&a.id==='11')&&chunks.map(a=>a.data).join('')===png));
   assert(await p.evaluate(()=>Number(getComputedStyle(document.querySelector('#toast')).zIndex)>Number(getComputedStyle(document.querySelector('.civitaiViewer')).zIndex)));
   await p.evaluate(()=>{chunks=[];showPost(1);});
   await p.getByRole('button',{name:'Download video'}).click();
   await p.waitForSelector('.viewerDownload.saved');
   const saved=await p.evaluate(()=>chunks);
   assert.equal(saved[0].format,'mp4');assert.equal(saved[0].id,'12');
   assert.deepEqual(Buffer.concat(saved.map(s=>Buffer.from(s.data,'base64'))),clip);
   assert(!requests.some(u=>u.endsWith('/11/full')),'Reused the cached full-size image');
   // A second tap while navigating should still write each post exactly once.
   await p.waitForSelector('.viewerDownload.saved',{state:'hidden'});
   await p.evaluate(()=>{chunks=[];mode='hold';delete window.release;showPost(0);});
   await button.click();await p.waitForFunction(()=>typeof release==='function');
   await p.evaluate(()=>showPost(1));await button.click();
   await p.evaluate(()=>release());
   await p.waitForFunction(()=>chunks.some(a=>a.id==='12'));
   assert(await p.evaluate(()=>new Set(chunks.map(a=>a.transfer)).size===2&&chunks.filter(a=>a.id==='11').map(a=>a.data).join('')===png));
   await p.waitForSelector('.viewerDownload.saved',{state:'hidden'});
   await p.evaluate(()=>{chunks=[];mode='cancel';showPost(0);});
   await button.click();await p.getByText('Save cancelled.',{exact:true}).waitFor();
   assert(await button.isEnabled());
   await p.evaluate(()=>{chunks=[];mode='fail';});await button.click();
   await p.getByText(/Download failed.*Storage full/).waitFor();
   assert.equal(await p.evaluate(()=>chunks.at(-1).op),'abortBrowseExport');
   await p.evaluate(()=>{chunks=[];mode='ok';showPost(2);});
   await button.click();await p.getByText(/Download failed.*Preview unavailable/).waitFor();
   await p.evaluate(()=>showPost(3));await button.click();
   await p.getByText(/Download failed.*full video/).waitFor();
   assert.equal(await p.evaluate(()=>chunks.length),0,'Do not save a thumbnail or video poster');
   // Join an in-flight original instead of fetching it again or exporting its preview.
   const original=Buffer.from(await p.evaluate(()=>{showPost(4);return jpeg;}),'base64');
   await button.click();
   await p.waitForSelector('.viewerDownload .spinner');
   await p.evaluate(()=>CivitaiBrowser.pauseMedia());
   sendImage(original);
   await p.waitForSelector('.viewerDownload.saved');
   assert.equal(requests.filter(u=>u.endsWith('/15/full')).length,1);
   const fresh=await p.evaluate(()=>chunks);
   assert.equal(fresh[0].format,'jpg');assert.deepEqual(Buffer.concat(fresh.map(s=>Buffer.from(s.data,'base64'))),original);
   assert.deepEqual(errors,[]);await p.close();
  }
  console.log('Browse downloads passed on phone and desktop layouts, including exact cached image/video bytes, metadata refresh, cancellation, errors and no thumbnail fallback.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
