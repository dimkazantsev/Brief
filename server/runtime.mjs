import {QA_CONFIG} from '../public/api/config.js';
import {createAccessHandler} from './access.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply=(status,body)=>({status,body,cookies:[],headers:{'Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8'}});
export function createRuntime(env=process.env,fetcher=fetch){
 // The public QA website MUST NOT accept real personal data. Enabling production
 // requires a separate approved host, HTTPS and an administrator-supplied org.
 let handler=null;
 const org=env.BRIEF_ORG_ID;
 if(env.BRIEF_DEPLOYMENT==='production'&&env.BRIEF_REGISTRATION_ENABLED==='true'&&uuid.test(org||'')){
  const origin=new URL(env.BRIEF_ORIGIN);
  const host=origin.hostname.replace(/\.+$/, '');
  if(env.VERCEL || host==='vercel.app' || host.endsWith('.vercel.app'))throw Error('QA host cannot enable real registration');
  handler=createAccessHandler({supabaseUrl:env.BRIEF_AUTH_URL,publicKey:env.BRIEF_AUTH_PUBLIC_KEY,origin:env.BRIEF_ORIGIN,organizationId:org,fetcher});
 }
 return async request=>{
  if(request.path==='/api/config'){
   if(request.method!=='GET'){
    const result=reply(405,{error:'method'});
    result.headers.Allow='GET';
    return result;
   }
   return reply(200,handler?{registrationEnabled:true,organizationId:org}:QA_CONFIG);
  }
  if(!handler)return reply(503,{error:'registration_disabled'});
  return handler(request);
 };
}
