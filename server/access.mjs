import {inviteLink,qrSvg} from './invite-qr.mjs';
// Server-only Supabase Auth + PostgREST adapter. Never deploy with the QA mock auth.
// Real deployment requires verified email, a secure same-origin HTTPS server, configured
// auth rate limits and schema exposure. No service-role key or DB credentials are used.
const ACCESS='__Host-brief_access', REFRESH='__Host-brief_refresh';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const email=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const text=(v,min,max)=>typeof v==='string'&&v.trim().length>=min&&v.trim().length<=max;
const cookie=(name,val,seconds)=>`${name}=${encodeURIComponent(val)}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict`;
const clear=()=>[cookie(ACCESS,'',0),cookie(REFRESH,'',0)];
const readCookie=(h,name)=>{try{return decodeURIComponent((h||'').split(';').map(s=>s.trim()).find(s=>s.startsWith(name+'='))?.slice(name.length+1)||'')}catch{return ''}};
export function passwordAcceptable(v,mail=''){return typeof v==='string'&&[...v].length>=15&&[...v].length<=128&&v.toLowerCase()!==mail.toLowerCase()&&!/^(.)\1+$/u.test(v)&&!['password12345678','123456789012345','qwertyuiopasdfgh'].includes(v.toLowerCase())}
const result=(status,body,cookies=[])=>({status,body,headers:{'Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8'},cookies});
export function createAccessHandler({supabaseUrl,publicKey,origin,organizationId=null,fetcher=fetch}){
  const provider=new URL(supabaseUrl), app=new URL(origin);
  let privileged=String(publicKey||'').startsWith('sb_secret_');try{privileged ||= JSON.parse(Buffer.from(String(publicKey).split('.')[1]||'', 'base64url').toString()).role==='service_role'}catch{}
  if(provider.protocol!=='https:'||app.protocol!=='https:'||!publicKey||privileged||provider.username||provider.password||provider.search||provider.hash)throw Error('Secure provider configuration required');
  async function request(path,{method='POST',data,token,profile=false}={}){
    const headers={apikey:publicKey,'Content-Type':'application/json'};
    if(token)headers.Authorization='Bearer '+token;
    if(profile)headers['Content-Profile']='brief';
    const response=await fetcher(new URL(path,provider),{method,headers,body:data===undefined?undefined:JSON.stringify(data),redirect:'error',signal:AbortSignal.timeout(10000)});
    let body=null;try{body=await response.json()}catch{}
    return {ok:response.ok,status:response.status,body};
  }
  const verified=u=>u&&uuid.test(u.id||'')&&typeof u.email==='string'&&!!u.email_confirmed_at;
  async function identity(token){if(!token)return null;const r=await request('/auth/v1/user',{method:'GET',token});return r.ok&&verified(r.body)?r.body:null}
  async function sessionCookies(r){const b=r.body;if(!r.ok||!b?.access_token||!b?.refresh_token)return null;const user=await identity(b.access_token);if(!user)return null;const seconds=Math.min(3600,Math.floor(Number(b.expires_in)||0));if(seconds<1)return null;return [cookie(ACCESS,b.access_token,seconds),cookie(REFRESH,b.refresh_token,604800)]}
  async function recover(body, reset) {
    const address = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!text(address, 3, 254) || !email.test(address)) return result(400, {error: 'invalid_email'});
    if (!reset) {
      const sent = await request('/auth/v1/recover', {data: {email: address}});
      if (sent.status === 429) return result(429, {error: 'try_later'});
      if (sent.status >= 500) return result(503, {error: 'provider_unavailable'});
      // Do not distinguish unknown accounts from accepted requests.
      return result(202, {status: 'recovery_requested'});
    }
    const denied = () => result(400, {error: 'recovery_failed'});
    if (typeof body.code !== 'string' || !/^\d{6,10}$/.test(body.code) ||
        !passwordAcceptable(body.password, address)) return denied();
    const verification = await request('/auth/v1/verify', {
      data: {type: 'recovery', email: address, token: body.code},
    });
    if (verification.status === 429) return result(429, {error: 'try_later'});
    if (verification.status >= 500) return result(503, {error: 'provider_unavailable'});
    const token = verification.body?.access_token;
    if (!verification.ok || !token) return denied();
    let changed = false;
    let revoked = false;
    try {
      const user = await identity(token);
      if (!user || user.email.trim().toLowerCase() !== address) return denied();
      const update = await request('/auth/v1/user', {method: 'PUT', token, data: {password: body.password}});
      if (!update.ok) return denied();
      changed = true;
    } finally {
      // The short-lived recovery session is never attached to a browser.
      try {
        revoked = (await request('/auth/v1/logout?scope=' + (changed ? 'global' : 'local'), {token})).ok;
      } catch { /* Report the unresolved revocation even when the update succeeded. */ }
    }
    return result(200, {passwordChanged: changed, providerRevocationConfirmed: revoked}, clear());
  }
  const page=b=>b.pageSize===undefined||Number.isInteger(b.pageSize)&&b.pageSize>=1&&b.pageSize<=100;
  const cursor=b=>b.after==null||uuid.test(b.after);
  const rpc={
    '/api/access/context':{name:'access_context',map:b=>uuid.test(b.orgId||'')?{o:b.orgId}:null},
    '/api/access/members':{name:'member_directory',map:b=>uuid.test(b.orgId||'')&&page(b)&&cursor(b)&&(b.state==null||['pending','active','suspended','graduated'].includes(b.state))?{o:b.orgId,wanted:b.state??null,after_user:b.after??null,page_size:b.pageSize??40}:null},
    '/api/access/invites':{name:'invite_directory',map:b=>uuid.test(b.orgId||'')&&page(b)&&cursor(b)?{o:b.orgId,after_id:b.after??null,page_size:b.pageSize??40}:null},
    '/api/access/revoke-invite':{name:'revoke_invite',map:b=>uuid.test(b.orgId||'')&&uuid.test(b.inviteId||'')?{o:b.orgId,i:b.inviteId}:null},
    '/api/access/register':{name:'register_member',map:(b,u)=>uuid.test(b.orgId||'')&&text(b.name,2,150)&&text(b.phone,5,32)&&(b.course==null||Number.isInteger(b.course)&&b.course>=1&&b.course<=10)&&(b.group==null||text(b.group,1,60))&&(b.invite==null||/^[a-f0-9]{64}$/.test(b.invite))?{o:b.orgId,n:b.name.trim(),c:b.course??null,g:b.group??null,p:b.phone.trim(),e:u.email,tok:b.invite??null}:null},
    '/api/access/invite':{name:'issue_invite',map:b=>uuid.test(b.orgId||'')&&['student','external'].includes(b.role)?{o:b.orgId,wanted:b.role}:null},
    '/api/access/approve':{name:'approve_member',map:b=>uuid.test(b.orgId||'')&&uuid.test(b.userId||'')?{o:b.orgId,u:b.userId}:null},
    '/api/access/appoint-moderator':{name:'appoint_moderator',map:b=>uuid.test(b.orgId||'')&&uuid.test(b.userId||'')?{o:b.orgId,u:b.userId}:null},
    '/api/access/appoint-leader':{name:'appoint_leader',map:b=>uuid.test(b.orgId||'')&&uuid.test(b.userId||'')&&uuid.test(b.directionId||'')?{o:b.orgId,u:b.userId,d:b.directionId}:null},
    '/api/access/restrict':{name:'restrict_member',map:b=>uuid.test(b.orgId||'')&&uuid.test(b.userId||'')&&['suspended','graduated'].includes(b.state)?{o:b.orgId,u:b.userId,new_state:b.state}:null}
  };
  return async function handle({method,path,headers={},body}){
    try{
      const token=readCookie(headers.cookie,ACCESS),refresh=readCookie(headers.cookie,REFRESH);
      if(method==='GET'&&path==='/api/auth/session'){
        if(headers.origin&&headers.origin!==app.origin)return result(403,{error:'origin'});
        const u=await identity(token);return u?result(200,{authenticated:true,id:u.id}):result(401,{authenticated:false});
      }
      if(method!=='POST')return result(405,{error:'method'});
      if(headers.origin!==app.origin||!/^application\/json(?:\s*;|$)/i.test(headers['content-type']||''))return result(403,{error:'origin_or_type'});
      if(!body||typeof body!=='object'||Array.isArray(body))return result(400,{error:'body'});
      if(path==='/api/auth/recovery' || path==='/api/auth/reset'){
        return await recover(body, path==='/api/auth/reset');
      }
      if(path==='/api/auth/signup'){
        if(!text(body.email,3,254)||!email.test(body.email)||!passwordAcceptable(body.password,body.email))return result(400,{error:'invalid_credentials'});
        const r=await request('/auth/v1/signup',{data:{email:body.email.trim().toLowerCase(),password:body.password}});
        if(!r.ok)return result(r.status===429?429:400,{error:'signup_failed'});
        if(r.body?.access_token)return result(503,{error:'email_confirmation_not_enforced'},clear());
        return result(202,{status:'email_confirmation_required'});
      }
      if(path==='/api/auth/login'||path==='/api/auth/refresh'){
        const login=path.endsWith('/login');
        if(login&&(!text(body.email,3,254)||!email.test(body.email)||!text(body.password,1,128)))return result(400,{error:'invalid_credentials'});
        if(!login&&!refresh)return result(401,{error:'session_required'},clear());
        const r=await request('/auth/v1/token?grant_type='+(login?'password':'refresh_token'),{data:login?{email:body.email.trim().toLowerCase(),password:body.password}:{refresh_token:refresh}});
        const cookies=await sessionCookies(r);return cookies?result(200,{authenticated:true},cookies):result(r.status===429?429:401,{error:'auth_failed'},clear());
      }
      if(path==='/api/auth/logout'){
        let revoked=false;try{if(token)revoked=(await request('/auth/v1/logout?scope=local',{token})).ok}catch{}
        return result(200,{authenticated:false,providerRevocationConfirmed:revoked},clear());
      }
      const route=Object.hasOwn(rpc,path)?rpc[path]:null;if(!route)return result(404,{error:'not_found'});
      const u=await identity(token);if(!u)return result(401,{error:'session_required'});
      if(organizationId&&body.orgId!==organizationId)return result(403,{error:'organization_scope'});
      const data=route.map(body,u);if(!data)return result(400,{error:'invalid_payload'});
      const r=await request('/rest/v1/rpc/'+route.name,{token,data,profile:true});
      if(!r.ok)return result(r.status===401?401:r.status===403||r.body?.code==='42501'?403:r.status===429?429:400,{error:'operation_denied'});
      if(path==='/api/access/invite'){const link=inviteLink(app.origin,r.body);return result(200,{link,qr:qrSvg(link)});}
      return result(200,{result:r.body});
    }catch{return result(503,{error:'provider_unavailable'});}
  };
}
