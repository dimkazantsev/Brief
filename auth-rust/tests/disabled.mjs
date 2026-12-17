import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const exe='auth-rust/target/debug/brief-auth';
const probe=createServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');
const port=probe.address().port;await new Promise(r=>probe.close(r));
const base='http://127.0.0.1:'+port;
const child=spawn(exe,[],{env:{PATH:process.env.PATH,PORT:String(port)},stdio:'ignore'});
try {
 let config;
 for(let i=0;i<60;i++){try{config=await (await fetch(base+'/api/config',{signal:AbortSignal.timeout(1000)})).json();break}catch{await delay(100)}}
 assert.equal(config.registrationEnabled,false);
 assert.equal(config.authEngine,'disabled');
 assert.equal((await fetch(base+'/api/auth/signup',{method:'POST',body:'{}'})).status,503);
 assert.equal((await fetch(base+'/api/config',{method:'POST',body:'{}'})).status,405);
 for(const env of [{BRIEF_AUTH_MODE:'production'},{BRIEF_AUTH_MODE:'integration'},{BRIEF_AUTH_MODE:'integration',BRIEF_SYNTHETIC_ONLY:'true',VERCEL:'1'}]){
   const r=spawnSync(exe,[],{env:{PATH:process.env.PATH,...env},timeout:3000,stdio:'ignore'});
   assert.equal(r.status,1);
 }
 console.log('PASS default disabled, production and Vercel integration rejected');
} finally {child.kill();}

const assets=mkdtempSync(join(tmpdir(),'brief-public-qa-'));
for(const file of ['index.html','style.css','app.mjs','rust-core.mjs','bootstrap.mjs','shell.mjs','brief_core.wasm']){
  writeFileSync(join(assets,file),file==='brief_core.wasm'?Buffer.from([0,97,115,109,1,0,0,0]):'QA asset '+file);
}
const portProbe=createServer();portProbe.listen(0,'127.0.0.1');await once(portProbe,'listening');
const qaPort=portProbe.address().port;await new Promise(r=>portProbe.close(r));
const qaBase='http://127.0.0.1:'+qaPort;
const qaChild=spawn(exe,[],{env:{PATH:process.env.PATH,PORT:String(qaPort),BRIEF_AUTH_MODE:'disabled',BRIEF_PUBLIC_QA:'true',BRIEF_QA_ASSET_DIR:assets},stdio:'ignore'});
try{
  let health;
  for(let i=0;i<60;i++){try{health=await(await fetch(qaBase+'/healthz',{signal:AbortSignal.timeout(1000)})).json();break}catch{await delay(100)}}
  assert.equal(health.status,'ok');
  assert.equal(health.authEngine,'disabled');
  for(const view of ['calendar','consult','announcements']){
    const page=await fetch(qaBase+'/?view='+view);
    assert.equal(page.status,200);
    assert.equal(page.headers.get('x-robots-tag'),'noindex');
    assert.match(await page.text(),/QA asset index.html/);
  }
  const cfg=await(await fetch(qaBase+'/api/config')).json();
  assert.equal(cfg.registrationEnabled,false);
  assert.equal(cfg.environment,'public-demo');
  assert.equal((await fetch(qaBase+'/brief_core.wasm')).headers.get('content-type'),'application/wasm');
  assert.equal((await fetch(qaBase+'/api/work/events',{method:'POST',body:'{}'})).status,503);
  assert.equal((await fetch(qaBase+'/work.html')).status,404);
  assert.equal((await fetch(qaBase+'/Cargo.toml')).status,404);
  assert.equal((await fetch(qaBase+'/api/config',{method:'POST',body:'{}'})).status,405);
  console.log('PASS public Rust QA host, exact assets, no registration, no connected routes, calendar preview links');
}finally{
  qaChild.kill();
  rmSync(assets,{recursive:true,force:true});
}

const neonEnv={PATH:process.env.PATH,BRIEF_AUTH_MODE:'neon-identity-qa',BRIEF_QA_ONLY:'true',BRIEF_ORIGIN:'https://127.0.0.1:8443',BRIEF_NEON_AUTH_URL:['https://ep-example.neonauth.c-10.eu-central-1.aws','neon.tech/brief_rust04a_qa/auth'].join('.')};
for(const extra of [{VERCEL:'1'},{BRIEF_PUBLIC_QA:'true'},{BRIEF_QA_ONLY:'false'},{BRIEF_NEON_AUTH_URL:'https://example.invalid/brief_rust04a_qa/auth'}]){
  assert.equal(spawnSync(exe,[],{env:{...neonEnv,...extra},timeout:3000,stdio:'ignore'}).status,1);
}
const neonProbe=createServer();neonProbe.listen(0,'127.0.0.1');await once(neonProbe,'listening');
const neonPort=neonProbe.address().port;await new Promise(r=>neonProbe.close(r));
const neonBase='http://127.0.0.1:'+neonPort;
const neonChild=spawn(exe,[],{env:{...neonEnv,PORT:String(neonPort)},stdio:'ignore'});
try{
  let config;
  for(let i=0;i<60;i++){try{config=await(await fetch(neonBase+'/api/config',{signal:AbortSignal.timeout(1000)})).json();break}catch{await delay(100)}}
  assert.equal(config.registrationEnabled,false);
  assert.equal(config.authEngine,'neon-session-check');
  assert.equal(config.workBackend,'not-connected');
  assert.equal((await fetch(neonBase+'/api/auth/session')).status,401);
  assert.equal((await fetch(neonBase+'/api/auth/session',{headers:{authorization:'Bearer forged'}})).status,401);
  assert.equal((await fetch(neonBase+'/api/auth/session',{headers:{origin:'https://elsewhere.invalid'}})).status,403);
  assert.equal((await fetch(neonBase+'/api/auth/signup',{method:'POST',body:'{}'})).status,503);
  assert.equal((await fetch(neonBase+'/api/work/events',{method:'POST',body:'{}'})).status,503);
  console.log('PASS isolated Neon session QA, forged bearer denied, signup and work transport disabled');
}finally{neonChild.kill()}

const runtimeUrl=new URL(['postgresql://ep-example.c-10.eu-central-1.aws','neon.tech/brief_rust04a_qa?sslmode=require'].join('.'));
runtimeUrl.username='brief_rust04a_runtime';
runtimeUrl.password='synthetic-fixture';
const runtimeOrg='20000000-0000-0000-0000-000000000001';
for(const extra of [{BRIEF_ORG_ID:''},{BRIEF_NEON_RUNTIME_DSN:'invalid'},{BRIEF_PUBLIC_QA:'true'}]){
  assert.equal(spawnSync(exe,[],{env:{...neonEnv,BRIEF_NEON_RUNTIME_DSN:runtimeUrl.href,BRIEF_ORG_ID:runtimeOrg,...extra},timeout:3000,stdio:'ignore'}).status,1);
}
const workProbe=createServer();workProbe.listen(0,'127.0.0.1');await once(workProbe,'listening');
const workPort=workProbe.address().port;await new Promise(r=>workProbe.close(r));
const workBase='http://127.0.0.1:'+workPort;
const workChild=spawn(exe,[],{env:{...neonEnv,PORT:String(workPort),BRIEF_NEON_RUNTIME_DSN:runtimeUrl.href,BRIEF_ORG_ID:runtimeOrg},stdio:'ignore'});
try{
  let config;
  for(let i=0;i<60;i++){try{config=await(await fetch(workBase+'/api/config',{signal:AbortSignal.timeout(1000)})).json();break}catch{await delay(100)}}
  assert.equal(config.workBackend,'neon-qa-configured');
  assert.equal(config.organizationId,runtimeOrg);
  const post={method:'POST',headers:{origin:neonEnv.BRIEF_ORIGIN,'content-type':'application/json'},body:JSON.stringify({orgId:runtimeOrg})};
  assert.equal((await fetch(workBase+'/api/work/announcements',post)).status,401);
  assert.equal((await fetch(workBase+'/api/work/projects',post)).status,503);
  assert.equal((await fetch(workBase+'/api/work/announcements',{...post,headers:{'content-type':'application/json'}})).status,403);
  assert.equal((await fetch(workBase+'/api/auth/signup',post)).status,503);
  console.log('PASS configured Neon work boundary rejects missing sessions and unrelated routes');
}finally{workChild.kill()}
