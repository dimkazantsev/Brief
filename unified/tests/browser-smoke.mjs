import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
const files=new Map([
  ['/',['dist/index.html','text/html']],
  ['/style.css',['dist/style.css','text/css']],
  ['/app.mjs',['dist/app.mjs','text/javascript']],
  ['/bootstrap.mjs',['dist/bootstrap.mjs','text/javascript']],
  ['/shell.mjs',['dist/shell.mjs','text/javascript']],
  ['/rust-core.mjs',['dist/rust-core.mjs','text/javascript']],
  ['/brief_core.wasm',['dist/brief_core.wasm','application/wasm']],
  ['/api/config',['dist/api/config','application/json']],
  ['/reference',['../docs/design/BRIEF_final.html','text/html']],
]);
const policy=JSON.parse(await readFile('vercel.json','utf8')).headers[0].headers;
const server=createServer(async(req,res)=>{
  const entry=files.get(req.url);
  if(!entry){res.writeHead(404).end();return}
  if(req.url!=='/reference')for(const h of policy)res.setHeader(h.key,h.value);
  res.setHeader('Content-Type',entry[1]);res.setHeader('Cache-Control','no-store');
  res.end(await readFile(entry[0]));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const driver=spawn('chromedriver',['--port=9515','--allowed-ips=127.0.0.1'],{stdio:'ignore'});
const driverUrl='http://127.0.0.1:9515';
async function cmd(path,body,method='POST'){
 const response=await fetch(driverUrl+path,{method,headers:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
 const data=await response.json();
 if(!response.ok||data.value?.error)throw Error(path+' '+JSON.stringify(data.value));
 return data.value;
}
let current;
try{
 let ready=false;
 for(let i=0;i<100;i++){
  try{ready=(await fetch(driverUrl+'/status',{signal:AbortSignal.timeout(500)})).ok;if(ready)break}catch{}
  await delay(100);
 }
 assert.ok(ready,'ChromeDriver unavailable');
 for(const width of [320,393,768,1024,1440]){
  const h=width<800?852:1050;
  const session=await cmd('/session',{capabilities:{alwaysMatch:{browserName:'chrome','goog:chromeOptions':{args:['--headless=new','--disable-background-networking','--no-first-run','--window-size='+width+','+h]}}}});
  current='/session/'+session.sessionId;
  const run=(path,body)=>cmd(current+path,body);
  await run('/goog/cdp/execute',{cmd:'Emulation.setDeviceMetricsOverride',params:{width,height:h,deviceScaleFactor:1,mobile:width<761}});
  await run('/goog/cdp/execute',{cmd:'Emulation.setEmulatedMedia',params:{features:[{name:'prefers-reduced-motion',value:'reduce'}]}});
  await run('/timeouts',{implicit:5000});
  const js=(script,args=[])=>run('/execute/sync',{script,args});
  const wait=async(fn)=>{for(let i=0;i<80;i++){if(await fn())return;await delay(100)}throw Error('UI readiness timeout at '+width)};
  const geometry=()=>js("return ['.top','.home-head','.focus-card','.day-summary'].map(s=>{const r=document.querySelector(s).getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(n=>Math.round(n*100)/100)})");
  const fits=()=>js('return document.documentElement.scrollWidth<=innerWidth+1');
  const click=async(selector)=>{const ref=await run('/element',{using:'css selector',value:selector});await run('/element/'+Object.values(ref)[0]+'/click',{})};
  await run('/url',{url:origin+'/reference'});
  await wait(()=>js("return document.querySelector('h1')?.textContent==='Мой день.'"));
  const expected=await geometry();
  await run('/url',{url:origin+'/'});
  await wait(()=>js("return document.documentElement.dataset.engine==='rust-wasm-v1'&&document.querySelector('h1')?.textContent==='Мой день.'"));
  assert.ok(await fits(),'home overflow '+width);
  assert.deepEqual(await geometry(),expected,'approved reference layout differs '+width);
  assert.ok(await js("return performance.getEntriesByType('resource').some(e=>e.name.endsWith('/brief_core.wasm'))"),'WASM not loaded');
  await click('.focus-card [data-act="task"]');
  await click('#modal [data-act="transition"][data-to="На проверке"]');
  assert.ok(await js("return JSON.parse(localStorage.getItem('brief-unified-demo-v1')).tasks.find(t=>t.id==='t1').performers.me==='На проверке'"));
  assert.ok(await js("return JSON.parse(localStorage.getItem('brief-unified-demo-v1')).tasks.find(t=>t.id==='t1').performers.m==='В работе'"));
  await click('#modal [data-act="close"]');
  await click('[data-act="role"]');
  await click('[data-act="setrole"][data-role="moderator"]');
  // Navigation through the same visible controls, both desktop and mobile.
  for(const route of ['projects','tasks','calendar','chats']){
    await click((width<=760?'.mobile-nav ':'.nav ')+'[data-route="'+route+'"]');
    assert.ok(await fits(),route+' overflow '+width);
  }
  await cmd(current,undefined,'DELETE');current=null;
  console.log('PASS real HTTP, WASM transition, reference geometry and navigation '+width+'px');
 }
}finally{
 if(current)await cmd(current,undefined,'DELETE').catch(()=>{});
 driver.kill();server.close();
}
