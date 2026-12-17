import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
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
