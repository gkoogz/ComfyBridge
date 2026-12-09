const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');

(async()=>{
 const {admit,default:plugin}=await import('../bridge/opencode-gate.mjs');
 const hooks={},event={sessionID:'ses_fixture'};
 plugin.setup({session:{hook:(name,fn)=>{hooks[name]=fn;}}});
 assert.deepEqual(Object.keys(hooks),['experimental.model.resolve','model.request']);
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'cb-gate-'));
 const key=path.join(folder,'opencode-gate.key'),token=path.join(folder,'token.txt');
 try{
  await admit(event,folder,async()=>assert.fail('no credentials while unlinked'));
  fs.writeFileSync(key,'installation');fs.writeFileSync(token,'bridge');
  let ticket,n=0;
  const refused=()=>Promise.reject(Object.assign(new Error('closed'),{cause:{code:'ECONNREFUSED'}}));
  const reply=decision=>({ok:true,status:200,json:async()=>({decision})});
  await admit(event,folder,async(url,opts)=>{
   const body=JSON.parse(opts.body);
   assert.equal(new URL(url).hostname,'127.0.0.1');
   assert.equal(opts.headers.Authorization,'Bearer bridge');
   assert.equal(body.key,'installation');assert.equal(body.session,event.sessionID);
   ticket??=body.ticket;assert.equal(ticket,body.ticket);
   if(url.includes(':18766/'))return refused();
   assert.equal(new URL(url).port,'18765');
   n++;
   if(n===1)return {ok:false,status:503};
   return reply(n===2?'wait':'run');
  });
  assert.equal(n,3);
  await assert.rejects(admit(event,folder,async()=>reply('stop')),/Cancelled/);
  let offline=0;
  await admit(event,folder,async()=>{offline++;return refused();});
  assert.equal(offline,6);
  console.log('Native gate passed for a sleeping worker, retries, cancellation, and standalone OpenCode.');
 }finally{
  for(const f of [key,token])if(fs.existsSync(f))fs.unlinkSync(f);
  fs.rmdirSync(folder);
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
