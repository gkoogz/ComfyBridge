const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch();
 try{
  const p=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true}),errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.route('https://studio.test/**',r=>r.fulfill({path:path.join(__dirname,'../android/assets',new URL(r.request().url()).pathname.slice(1)||'index.html')}));
  await p.route('**/local/**',r=>{
   const i=Number(r.request().url().split('/').at(-2)),height=i%2?450:300;
   return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="'+height+'"><rect width="300" height="'+height+'" fill="hsl('+i*39+',40%,30%)"/><text x="150" y="160" fill="white" font-size="70" text-anchor="middle">'+i+'</text></svg>'});
  });
  await p.addInitScript(()=>window.Native={configuration:()=>JSON.stringify({device:'test',paired:false}),notificationRoute:()=>''});
  await p.goto('https://studio.test');await p.waitForSelector('#connect');
  await p.evaluate(()=>{
   heartbeat=poll=syncSettings=syncNotes=syncShelf=()=>{};
   window.opened=[];initProvenance=(_,item)=>opened.push(item.id);
   library=Array.from({length:80},(_,i)=>({id:String(i),kind:'image',width:300,height:i%2?450:300,created:100-i,local:'fixture',archived:i===22}));
   navigate('library');openMedia(library[21]);
  });
  const id=()=>p.locator('#viewer').getAttribute('data-id'),row=p.locator('.libraryStrip');
  const checkRow=async()=>{
   await p.waitForSelector('#viewer .original');await row.waitFor({timeout:3000});
   const boxes=await row.locator('button').evaluateAll(buttons=>buttons.map(b=>{
    const r=b.getBoundingClientRect();return {left:r.left,right:r.right,selected:b.getAttribute('aria-current')==='true'};
   }).sort((a,b)=>a.left-b.left));
   const current=boxes.find(b=>b.selected);
   assert(Math.abs((current.left+current.right)/2-195)<1);
   assert(boxes.length>4&&boxes.length<15);
   for(let i=1;i<boxes.length;i++)assert.equal(boxes[i].left,boxes[i-1].right);
   const large=await p.locator('#viewer .original').boundingBox();
   assert(Math.abs(large.width-390)<.1);assert(large.height>=584.9);
  };
  await checkRow();
  const cdp=await p.context().newCDPSession(p);
  const touch=(type,x,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:x==null?[]:[{x,y}]});
  async function swipe(x,end,y,release=true){
   await touch('touchStart',x,y);
   for(let i=1;i<=10;i++)await touch('touchMove',x+(end-x)*i/10,y);
   if(release)await touch('touchEnd');
  }
  await p.waitForTimeout(300);
  const bounds=await row.boundingBox();
  if(process.env.LIBRARY_SHOT)await p.screenshot({path:process.env.LIBRARY_SHOT});
  await swipe(195,65,bounds.y+20,false);
  await p.waitForSelector('.libraryScrubPreview',{timeout:3000});
  assert.equal(await p.locator('.libraryStrip [aria-current=true]').getAttribute('data-index'),'24');
  assert.deepEqual(await p.evaluate(()=>opened),['21']);
  await touch('touchEnd');await p.waitForTimeout(100);
  assert.equal(await id(),'25');await checkRow();
  assert.deepEqual(await p.evaluate(()=>opened),['21','25']);
  await p.locator('.libraryStrip [data-index="20"]').tap({timeout:2000});
  assert.equal(await id(),'20');
  await swipe(335,145,300);assert.equal(await id(),'21');
  await swipe(147,340,320);assert.equal(await id(),'20');
  await swipe(310,120,300,false);await touch('touchCancel');assert.equal(await id(),'20');
  await swipe(330,145,300);assert.equal(await id(),'21');
  await p.setViewportSize({width:390,height:670});await row.waitFor({state:'hidden',timeout:3000});
  await p.setViewportSize({width:390,height:844});await checkRow();
  await swipe(95,280,300);await p.waitForSelector('#viewer',{state:'hidden',timeout:3000});
  assert.deepEqual(errors,[]);
  console.log('Library strip spacing, sizing, centering, touch scrubbing, tap, archive exclusion, paging, cancellation and return gestures passed.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
