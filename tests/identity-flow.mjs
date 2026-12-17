// Run only through scripts/test-identity.sh, never against a shared database.
import {spawn, spawnSync} from 'node:child_process';
import {randomBytes, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {readFileSync, copyFileSync, chmodSync, writeFileSync} from 'node:fs';
import {createServer as httpServer, request} from 'node:http';
import {createServer as httpsServer} from 'node:https';
import {createServer} from 'node:net';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {browsers, localUI} from './identity-browser.mjs';
import {createAccessHandler} from '../server/access.mjs';
import {createApiServer} from '../server/http.mjs';

const [dir, pgPort] = process.argv.slice(2);
const host = '127.0.0.1';
const database = 'brief_identity_qa';
const password = () => randomBytes(32).toString('hex');
const authPassword = password(), restPassword = password(), signingKey = password();
const orgId = randomUUID();
const running = [], listeners = [];
const mail = [];
let timetableSourceStatus = 200;
let timetableSourceExtra = '';
const reminderDeliveries = new Map();
let reminderDeliveryRequests = 0;
let reminderLoseReply = false;
let timetableSourceCalendar = null;
let timetableRequests = 0;
const syntheticCalendar = [
  'BEGIN:VCALENDAR','PRODID:-//Altai State University//Timetable Calendar//RU',
  'VERSION:2.0','CALSCALE:GREGORIAN','METHOD:PUBLISH','X-WR-CALNAME:Группа QA group, АлтГУ',
  'X-WR-TIMEZONE:Asia/Krasnoyarsk','BEGIN:VTIMEZONE','TZID:Asia/Krasnoyarsk',
  'X-LIC-LOCATION:Asia/Krasnoyarsk','BEGIN:STANDARD','TZOFFSETFROM:+0700',
  'TZOFFSETTO:+0700','TZNAME:KRAST','DTSTART:19700101T000000','END:STANDARD','END:VTIMEZONE',
  'BEGIN:VEVENT','DTSTART;TZID=Asia/Krasnoyarsk:20261214T090000',
  'DTEND;TZID=Asia/Krasnoyarsk:20261214T103000','UID:QA-1','DESCRIPTION:QA private label',
  'LOCATION:QA room','STATUS:CONFIRMED','SUMMARY:09:00 QA lesson (QA room)',
  'END:VEVENT','END:VCALENDAR'
].join('\r\n')+'\r\n';
const tls = {key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem'))};
const databaseUrl = (user, secret) => 'postgresql://' + user + ':' + secret +
  '@' + host + ':' + pgPort + '/' + database + '?sslmode=disable';
const dbEnv = {
  PATH: process.env.PATH, PGHOST: host, PGHOSTADDR: host, PGPORT: pgPort,
  PGDATABASE: database, PGUSER: 'brief_ci', PGPASSWORD: process.env.POSTGRES_PASSWORD,
  PGCONNECT_TIMEOUT: '5',
};

function check(value, label) {
  if (!value) throw new Error(label);
}

function sql(input, label) {
  const result = spawnSync('psql', ['-X', '-qAtw', '-v', 'ON_ERROR_STOP=1'], {
    env: dbEnv, encoding: 'utf8', input, timeout: 30000,
  });
  // Never publish SQL, passwords, SMTP contents, identifiers or API response bodies.
  check(result.status === 0, 'SQL failed: ' + label);
  return result.stdout.trim();
}

async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  listeners.push(server);
  return server.address().port;
}

async function availablePort() {
  const probe = createServer();
  const port = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  return port;
}

async function start(binary, env, port, path) {
  const service = spawn(join(dir, binary), [], {
    cwd: dir, env: {PATH: process.env.PATH, ...env}, stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.push(service);
  // Match known failure classes in memory. Never print raw provider output.
  let startup = '', failed = false;
  function collect(chunk) { startup = (startup + chunk).slice(-4096); }
  service.stdout.on('data', collect);
  service.stderr.on('data', collect);
  service.on('error', () => { failed = true; });
  function diagnostic() {
    const categories = ['permission denied', 'does not exist', 'connection refused', 'failed to connect',
      'required key', 'missing required', 'API_EXTERNAL_URL', 'DATABASE_URL', 'migrat', 'configuration',
      'auth.users', 'postgres', 'jwt', 'SMTP', 'GOTRUE', 'fatal', 'address already in use', 'panic'];
    return categories.filter(word => startup.toLowerCase().includes(word.toLowerCase())).join(',') +
      ' ' + (startup.match(/SQLSTATE [0-9A-Z]{5}/)?.[0] ?? '') +
      ' ' + (startup.match(/(?:GOTRUE|DB)_[A-Z_]{3,48}/)?.[0] ?? '');
  }
  for (let i = 0; i < 120; i++) {
    check(!failed && service.exitCode === null, binary + ' did not start (' + service.exitCode + '): ' + diagnostic());
    try {
      const response = await fetch('http://' + host + ':' + port + path, {signal: AbortSignal.timeout(1000)});
      await response.body?.cancel();
      if (response.status < 500) {
        service.stdout.off('data', collect);
        service.stderr.off('data', collect);
        service.stdout.resume();
        service.stderr.resume();
        startup = '';
        return;
      }
    } catch { /* Wait for migrations and the loopback listener. */ }
    await delay(250);
  }
  throw new Error(binary + ' readiness timeout');
}

// Memory-only SMTP recipient for synthetic addresses. No forwarding or delivery.
function receiveMail(socket) {
  let input = '', message = null;
  socket.setTimeout(15000, () => socket.destroy());
  socket.on('error', () => socket.destroy());
  socket.write('220 localhost ESMTP\r\n');
  socket.on('data', data => {
    input += data.toString();
    while (input.includes('\r\n')) {
      const end = input.indexOf('\r\n');
      const line = input.slice(0, end);
      input = input.slice(end + 2);
      if (message !== null) {
        if (line !== '.') { message.push(line); continue; }
        mail.push(message.join('\r\n'));
        message = null;
      } else if (line === 'DATA') {
        message = [];
        socket.write('354 Send message\r\n');
        continue;
      } else if (line === 'QUIT') {
        socket.end('221 Closing\r\n');
        return;
      } else if (/^RCPT TO:/i.test(line) && !/@example\.invalid>/i.test(line)) {
        socket.write('550 Test recipients only\r\n');
        continue;
      }
      socket.write('250 localhost\r\n');
    }
  });
}

// Supabase-compatible gateway paths over an ephemeral, locally trusted TLS certificate.
function gateway(authPort, restPort) {
  return httpsServer(tls, (req, res) => {
    if(req.url==='/qa/timetable.ics'&&req.method==='GET'){
      timetableRequests++;
      if(req.headers.authorization||req.headers.apikey||req.headers.cookie)return res.writeHead(403).end();
      if(timetableSourceStatus!==200)return res.writeHead(timetableSourceStatus,{'content-type':'text/html'}).end('404 Not Found');
      return res.writeHead(200,{'content-type':'text/calendar; charset=utf-8'}).end((timetableSourceCalendar??syntheticCalendar).replace('END:VCALENDAR',timetableSourceExtra+'END:VCALENDAR'));
    }
    if(req.url==='/qa/reminder-delivery'&&req.method==='POST'){
      const key=req.headers['idempotency-key'];
      if(req.headers.authorization||req.headers.apikey||req.headers.cookie||!(/^[0-9a-f]{64}$/.test(key??'')))return res.writeHead(403).end();
      let raw='';
      req.on('data',chunk=>{raw+=chunk;if(raw.length>4096)req.destroy()});
      req.on('end',()=>{
        try{
          const body=JSON.parse(raw);
          if(typeof body.title!=='string'||typeof body.starts_at!=='string'||Object.keys(body).length!==2)return res.writeHead(400).end();
          reminderDeliveryRequests++;
          if(!reminderDeliveries.has(key))reminderDeliveries.set(key,body);
          if(reminderLoseReply){reminderLoseReply=false;return res.writeHead(503).end()}
          return res.writeHead(204).end();
        }catch{return res.writeHead(400).end()}
      });
      return;
    }
    const auth = req.url.startsWith('/auth/v1/');
    if (!auth && !req.url.startsWith('/rest/v1/rpc/')) return res.writeHead(404).end();
    const upstream = request({
      host, port: auth ? authPort : restPort, path: req.url.slice(8),
      method: req.method, headers: req.headers,
    }, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    upstream.on('error', () => res.writeHead(502).end());
    req.pipe(upstream);
  });
}

async function receiveMessage() {
  for (let i = 0; i < 60 && !mail.length; i++) await delay(100);
  const raw = mail.shift();
  check(raw, 'No confirmation received at local SMTP');
  const body = raw.split(/\r\n\r\n/).slice(1).join('\r\n\r\n');
  return /Content-Transfer-Encoding: base64/i.test(raw)
    ? Buffer.from(body, 'base64').toString('utf8')
    : body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

async function confirmEmail(provider) {
  const decoded = await receiveMessage();
  const href = decoded.match(/href=["']([^"']*\/verify\?[^"']+)["']/i)?.[1];
  check(href, 'Missing confirmation link');
  const link = new URL(href.replaceAll('&amp;', '&'));
  check(link.origin === provider, 'Unexpected confirmation origin');
  check(link.pathname === '/auth/v1/verify', 'Unexpected confirmation path');
  const response = await fetch(link, {redirect: 'manual', signal: AbortSignal.timeout(10000)});
  check([302, 303].includes(response.status) && !response.headers.get('location')?.includes('error='), 'Email confirmation failed');
}

function client(origin) {
  const cookies = new Map();
  const call = async (path, body, expected = 200) => {
    const headers = {origin, 'content-type': 'application/json'};
    headers.cookie = [...cookies].map(([key, value]) => key + '=' + value).join('; ');
    const response = await fetch(origin + '/api/' + path, {
      method: body === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(15000),
    });
    check((Array.isArray(expected)?expected.includes(response.status):response.status===expected), path + ' HTTP ' + response.status + ' expected ' + expected);
    for (const cookie of response.headers.getSetCookie()) {
      check(cookie.startsWith('__Host-') && cookie.includes('HttpOnly; Secure; SameSite=Strict'), 'Unsafe cookie');
      const [key, value] = cookie.split(';')[0].split('=');
      if (value) cookies.set(key, value);
      else cookies.delete(key);
    }
    const result = await response.json();
    check(!result.access_token && !result.refresh_token, 'Token in JSON');
    return result;
  };
  // Only the disposable test harness uses this ephemeral synthetic credential.
  call.qaAccessToken = () => cookies.get('__Host-brief_access');
  return call;
}

async function exercise(origin, provider) {
  const owner = client(origin), student = client(origin);
  async function enroll(call, email) {
    const credentials = {email, password: password()};
    await call('auth/signup', credentials, 202);
    await call('auth/login', credentials, 401);
    await confirmEmail(provider);
    await call('auth/login', credentials);
    const {id} = await call('auth/session');
    check(/^[0-9a-f-]{36}$/.test(id), 'Missing identity');
    return {id, credentials};
  }
  const {id: ownerId, credentials: ownerLogin} = await enroll(owner, 'owner@example.invalid');
  const {id: studentId, credentials: studentLogin} = await enroll(student, 'student@example.invalid');
  check(ownerId !== studentId, 'Sessions overlap');
  console.log('PASS two real Auth sessions with local SMTP confirmation and pre-confirmation denial');
  // Disposable bootstrap only. Both identities were issued and verified by Auth.
  sql("insert into brief.organizations (id,name) values ('" + orgId + "', 'Synthetic QA');" +
      "insert into brief.platform_owner (user_id) values ('" + ownerId + "');", 'bootstrap');
  check((await owner('access/context', {orgId})).result.role === 'owner', 'Owner role missing');
  const invitation = await owner('access/invite', {orgId, role: 'student'});
  const invite = new URLSearchParams(new URL(invitation.link).hash.slice(1)).get('invite');
  check(invite?.length === 64, 'Invalid invitation');
  check(invitation.link.startsWith(origin+'/registration.html#invite=') && !new URL(invitation.link).search,'Invite URL not confined to fragment');
  check(invitation.qr.startsWith('<svg xmlns=') && invitation.qr.includes('shape-rendering="crispEdges"') && !invitation.qr.includes(invite),'Invalid QR response');
  if(process.env.BRIEF_RUST_AUTH_BIN) {
    // Actual decoder in the disposable CI environment, not merely SVG shape validation.
    const match=invitation.qr.match(/viewBox="0 0 (\d+) (\d+)"/);
    const n=Number(match?.[1]);
    check(n>=29 && n<=185 && n===Number(match?.[2]),'QR viewbox');
    const scale=4, size=n*scale, pixels=Buffer.alloc(size*size,255);
    for(const m of invitation.qr.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) {
      const x=Number(m[1]),y=Number(m[2]);
      check(x>=4&&y>=4&&x<n-4&&y<n-4,'QR quiet zone');
      for(let dy=0;dy<scale;dy++) pixels.fill(0,(y*scale+dy)*size+x*scale,(y*scale+dy)*size+(x+1)*scale);
    }
    const raster=Buffer.concat([Buffer.from('P5\n'+size+' '+size+'\n255\n'),pixels]);
    const decoded=spawnSync('zbarimg',['--quiet','--raw','-'],{input:raster,encoding:'utf8',timeout:5000});
    check(decoded.status===0&&decoded.stdout.trim()===invitation.link,'QR decode failed');
    console.log('PASS invitation QR decodes to exact fragment URL');
    await owner('access/context',{orgId:randomUUID()},403);
    await owner('access/members',{orgId,pageSize:101},400);
    await owner('access/members',{orgId,after:'invalid'},400);
    await owner('access/invite',{orgId,role:'owner'},400);
    await owner('access/arbitrary',{orgId},404);
    const disposable=await owner('access/invite',{orgId,role:'external'});
    check(disposable.link.includes('#invite='),'External invite missing');
    const rows=(await owner('access/invites',{orgId,pageSize:100})).result;
    const external=rows.find(x=>x.intended_role==='external'&&x.status==='active');
    check(external,'External invite directory missing');
    check((await owner('access/revoke-invite',{orgId,inviteId:external.id})).result===true,'Revoke failed');
    check((await owner('access/revoke-invite',{orgId,inviteId:external.id})).result===false,'Revoke repeated');
    check((await owner('access/invites',{orgId,pageSize:100})).result.some(x=>x.id===external.id&&x.status==='revoked'),'Revoked status missing');
    console.log('PASS Rust access scope, invalid payloads, invitation directory and revocation');
  }
  const ui = await browsers({dir, origin, port: await availablePort(), running, check});
  await ui.owner.login(ownerLogin);
  await ui.student.login(studentLogin, '#invite=' + invite);
  await ui.student.apply();
  const context = async () => (await student('access/context', {orgId})).result;
  check((await context()).state === 'pending', 'Pending expected');
  await student('access/members', {orgId}, 403);
  await student('access/invite', {orgId, role: 'student'}, 403);
  await ui.owner.approve();
  await ui.student.reload('Допущен');
  check((await context()).state === 'active', 'Active expected');
  if(process.env.BRIEF_RUST_AUTH_BIN) {
    const directionId=randomUUID();
    sql("insert into brief.directions(id,org_id,name) values ('"+directionId+"','"+orgId+"','QA Direction');",'direction fixture');
    // Project and task API exercised with genuine Auth cookies and PostgREST.
    const projectId=randomUUID(),taskId=randomUUID(),secondTask=randomUUID();
    await owner('work/projects',{orgId:randomUUID()},403);
    await student('work/create-project',{orgId,directionId,projectId,title:'QA Project'},403);
    check((await owner('work/create-project',{orgId,directionId,projectId,title:'QA Project',description:'QA description',due:'2026-12-18T10:00:00Z'})).result===projectId,'Project creation failed');
    const projectReplay={orgId,directionId,projectId,title:'QA Project',description:'QA description',due:'2026-12-18T10:00:00Z'};
    const projectRepeats=await Promise.all([1,2].map(()=>owner('work/create-project',projectReplay)));
    check(projectRepeats.every(x=>x.result===projectId),'Project replay');
    check((await owner('work/create-project',{...projectReplay,title:'Different title'},409)).error==='creation_conflict','Project conflict');
    check(sql("select count(*) from brief.audit_events where org_id='"+orgId+"' and object_id='"+projectId+"' and action='project.create';",'project create audit')==='1','Project duplicate audit');
    const createdProject=(await owner('work/projects',{orgId,pageSize:1})).result[0];
    check(createdProject.id===projectId&&createdProject.description==='QA description'&&Date.parse(createdProject.due_at)===Date.parse('2026-12-18T10:00:00Z')&&createdProject.progress===0,'Project metadata');
    await owner('work/create-project',{orgId,directionId,projectId:randomUUID(),title:'Oversized',description:'x'.repeat(501)},400);
    await owner('work/create-task',{orgId,projectId,taskId,title:'QA task',assignees:[studentId,studentId]},400);
    await owner('work/create-task',{orgId,projectId,taskId,title:'QA task',assignees:[randomUUID()]},400);
    await student('work/create-task',{orgId,projectId,taskId,title:'QA task',assignees:[studentId]},403);
    const taskReplay={orgId,projectId,taskId,title:'QA task',description:'Synthetic',assignees:[studentId]};
    const taskCreates=await Promise.all([1,2].map(()=>owner('work/create-task',taskReplay)));
    check(taskCreates.every(x=>x.result===taskId),'Concurrent task creation replay');
    check((await owner('work/create-task',{...taskReplay,title:'Different title'},409)).error==='creation_conflict','Task conflict');
    await student('work/create-task',taskReplay,403);
    check(sql("select count(*) from brief.audit_events where org_id='"+orgId+"' and object_id='"+taskId+"' and action='task.create';",'task create audit')==='1','Task duplicate audit');
    const initial=(await student('work/tasks',{orgId,projectId,mine:true})).result;
    check(initial.length===1&&initial[0].id===taskId&&initial[0].version===1&&initial[0].performers.length===1,'Task projection');
    await student('work/tasks',{orgId,pageSize:21},400);
    await student('work/task-action',{orgId,taskId,version:1,action:'approve'},403);
    const race=await Promise.all([1,2].map(()=>student('work/task-action',{orgId,taskId,version:1,action:'accept'},[200,409])));
    check(race.filter(x=>x.result?.state==='in_progress'&&x.result.version===2).length===1 && race.filter(x=>x.error==='stale_version').length===1,'Optimistic lock race');
    check((await owner('work/create-task',taskReplay)).result===taskId,'Replay after acceptance');
    const replayed=(await student('work/task-detail',{orgId,taskId})).result[0];
    check(replayed.version===2&&replayed.state==='in_progress','Replay changed task state');
    console.log('PASS same-author create replay, concurrent task creation, conflict and unchanged performer state');
    await owner('work/submit-result',{orgId,taskId,version:2,result:'Not assigned',links:[]},403);
    await student('work/submit-result',{orgId,taskId,version:2,result:'Unsafe',links:['javascript:alert(1)']},400);
    check((await student('work/submit-result',{orgId,taskId,version:2,result:'QA first result',links:['https://example.invalid/first']})).result.state==='review','Submit with result');
    await student('work/submit-result',{orgId,taskId,version:2,result:'Stale',links:[]},409);
    await owner('work/task-action',{orgId,taskId,version:3,action:'return'},400);
    check((await owner('work/task-action',{orgId,taskId,version:3,action:'return',reason:'QA revision'})).result.state==='in_progress','Return');
    check(sql("select count(*) from brief.audit_events where org_id='"+orgId+"' and object_id='"+taskId+"' and action='task.return' and reason='QA revision';",'return audit')==='1','Return reason not persisted');
    await student('work/submit-result',{orgId,taskId,version:4,result:'QA revised result',links:['https://example.invalid/revised']});
    check((await owner('work/task-action',{orgId,taskId,version:5,action:'approve'})).result.state==='done','Approve');
    await student('work/task-action',{orgId,taskId,version:6,action:'accept'},400);
    const resultPage=(await owner('work/results',{orgId,taskId,pageSize:1})).result;
    check(resultPage.length===1&&resultPage[0].submitted_version===5&&resultPage[0].result_text==='QA revised result'&&resultPage[0].links[0]==='https://example.invalid/revised','Revised result');
    const previousResult=(await student('work/results',{orgId,taskId,pageSize:1,beforeVersion:5})).result;
    check(previousResult.length===1&&previousResult[0].submitted_version===3&&previousResult[0].result_text==='QA first result','Immutable previous result');
    await student('work/results',{orgId,taskId:randomUUID()},403);
    check(sql("select count(*) from brief.task_submissions where org_id='"+orgId+"' and task_id='"+taskId+"';",'result snapshots')==='2','Unexpected submission count');
    console.log('PASS atomic submission, version conflict, HTTPS links, revision history and visibility');
    // The owner also has a synthetic membership, purely to exercise two independent performers.
    sql("insert into brief.members(org_id,user_id,role,state,display_name) values ('"+orgId+"','"+ownerId+"','student','active','QA owner member');",'assignee fixture');
    await owner('work/create-task',{orgId,projectId,taskId:secondTask,title:'QA multi',assignees:[studentId,ownerId]});
    await student('work/task-action',{orgId,taskId:secondTask,version:1,action:'accept'});
    check((await student('work/task-action',{orgId,taskId:secondTask,version:2,action:'submit'})).result.state==='in_progress','Independent assignment aggregate');
    check((await owner('work/task-action',{orgId,taskId:secondTask,version:3,action:'decline',reason:'QA unavailable'})).result.state==='review','Declined assignment aggregate');
    const row=(await owner('work/tasks',{orgId,projectId})).result.find(x=>x.id===secondTask);
    check(row.performers.some(p=>p.id===ownerId&&p.state==='declined'&&p.reason==='QA unavailable')&&row.performers.some(p=>p.id===studentId&&p.state==='review'),'Independent performer state');
    await owner('work/task-action',{orgId,taskId:secondTask,version:4,action:'approve'});
    const first=(await owner('work/tasks',{orgId,projectId,pageSize:1})).result;
    const next=(await owner('work/tasks',{orgId,projectId,pageSize:1,after:first[0].id})).result;
    check(first.length===1&&next.length===1&&first[0].id!==next[0].id,'Keyset pages');
    const longTask=randomUUID(),description='\u6f22'.repeat(8000);
    await owner('work/create-task',{orgId,projectId,taskId:longTask,title:'QA long task',description,assignees:[studentId]});
    check((await owner('work/tasks',{orgId,projectId,pageSize:20})).result.find(t=>t.id===longTask)?.description===description,'Long description lost');
    await owner('work/create-task',{orgId,projectId,taskId:randomUUID(),title:'QA oversized',description:description+'A',assignees:[studentId]},400);
    const hiddenTask=randomUUID();
    await owner('work/create-task',{orgId,projectId,taskId:hiddenTask,title:'QA private to owner',assignees:[ownerId]});
    const full=(await owner('work/projects',{orgId})).result.find(p=>p.id===projectId);
    const restricted=(await student('work/projects',{orgId})).result.find(p=>p.id===projectId);
    check(full.visible_tasks===4&&full.visible_done===2&&full.progress===50,'Owner progress');
    check(restricted.visible_tasks===3&&restricted.visible_done===2&&restricted.progress===67,'Student progress must exclude hidden task');
    await student('work/history',{orgId,taskId:hiddenTask},403);
    await student('work/results',{orgId,taskId:hiddenTask},403);
    console.log('PASS project metadata and progress scoped to visible tasks');
    const completed=(await student('work/tasks',{orgId,projectId,state:'done',mine:true,pageSize:1})).result;
    check(completed.length===1&&completed[0].state==='done','Filtered task first page');
    const completedNext=(await student('work/tasks',{orgId,projectId,state:'done',mine:true,pageSize:1,after:completed[0].id})).result;
    check(completedNext.length===1&&completedNext[0].state==='done'&&completedNext[0].id!==completed[0].id,'Filter before keyset limit');
    const assigned=(await student('work/tasks',{orgId,projectId,state:'assigned'})).result;
    check(assigned.length===1&&assigned[0].id===longTask,'Filtered visibility');
    check((await owner('work/tasks',{orgId,projectId,state:'assigned',mine:true})).result.every(t=>t.id===hiddenTask),'Mine filter');
    check((await student('work/tasks',{orgId,projectId,state:'review'})).result.length===0,'Empty filter');
    await student('work/tasks',{orgId,state:'owner'},400);
    console.log('PASS typed task state, mine, visibility and filter-before-pagination');
    console.log('PASS 8000 Unicode characters and transactional return reason persistence');
    console.log('PASS Rust project/task RPC, verified roles, concurrent version conflict, independent performers and pagination');
    const hist=(await student('work/history',{orgId,taskId,pageSize:20})).result;
    check(hist.length===6 && hist[0].action==='task.approve' && hist.some(r=>r.action==='task.return'&&r.reason==='QA revision'),'History missing or unordered');
    const historyFirst=(await student('work/history',{orgId,taskId,pageSize:1})).result;
    const historyNext=(await student('work/history',{orgId,taskId,pageSize:1,after:historyFirst[0].id})).result;
    check(historyNext.length===1&&historyNext[0].id!==historyFirst[0].id,'History cursor');
    await student('work/history',{orgId,taskId:randomUUID()},403);
    await student('work/history',{orgId,taskId:secondTask,after:historyFirst[0].id},400);
    await student('work/candidates',{orgId,projectId},403);
    const firstCandidate=(await owner('work/candidates',{orgId,projectId,pageSize:1})).result;
    const nextCandidate=(await owner('work/candidates',{orgId,projectId,pageSize:1,after:firstCandidate[0].user_id})).result;
    check(firstCandidate.length===1&&nextCandidate.length===1&&firstCandidate[0].user_id!==nextCandidate[0].user_id,'Candidate pagination');
    check(Object.keys(firstCandidate[0]).sort().join(',')==='display_name,user_id','Candidate data minimization');
    check((await student('work/managed-projects',{orgId})).result.length===0,'Student managed projects');
    console.log('PASS scoped audit history, foreign cursor denial, minimal assignment directory and paging');
    const foundCandidates=(await owner('work/candidates',{orgId,projectId,query:'qa student'})).result;
    check(foundCandidates.length===1&&foundCandidates[0].user_id===studentId,'Candidate literal case-insensitive search');
    check((await owner('work/candidates',{orgId,projectId,query:'%'})).result.length===0,'Search wildcard must be literal');
    check((await owner('work/candidates',{orgId,projectId,query:'not-a-synthetic-person'})).result.length===0,'Empty candidate search');
    await owner('work/candidates',{orgId,projectId,query:'x'.repeat(101)},400);
    await student('work/candidates',{orgId,projectId,query:'QA'},403);
    await owner('work/candidates',{orgId:randomUUID(),projectId,query:'QA'},403);
    console.log('PASS scoped candidate search, case folding, literal matching and empty results');
    const now=new Date();
    const monday=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()));
    monday.setUTCDate(monday.getUTCDate()-(monday.getUTCDay()+6)%7);
    const nextWeek=new Date(monday);nextWeek.setUTCDate(nextWeek.getUTCDate()+7);
    const stamp=d=>d.toISOString().replace('.000Z','Z');
    const due=new Date(now);due.setUTCHours(12,0,0,0);
    const calendarId=randomUUID(),hiddenCalendarId=randomUUID();
    await owner('work/create-task',{orgId,projectId,taskId:calendarId,title:'QA calendar deadline',due:stamp(due),assignees:[studentId]});
    await owner('work/create-task',{orgId,projectId,taskId:hiddenCalendarId,title:'QA owner calendar deadline',due:stamp(due),assignees:[ownerId]});
    const range={orgId,start:stamp(monday),end:stamp(nextWeek)};
    const calendar=(await student('work/calendar',range)).result;
    check(calendar.length===1&&calendar[0].id===calendarId,'Personal calendar visibility');
    check((await owner('work/calendar',range)).result.every(t=>t.id!==calendarId),'Owner personal calendar');
    check((await student('work/calendar',{...range,after:calendarId})).result.length===0,'Calendar keyset');
    await student('work/calendar',{...range,orgId:randomUUID()},403);
    await student('work/calendar',{...range,end:'2099-01-01T00:00:00Z'},400);
    await student('work/calendar',{...range,pageSize:21},400);
    const eventId=randomUUID(),consultationId=randomUUID();
    const eventEnd=new Date(+due+3600000);
    const eventBody={orgId,eventId,kind:'event',title:'QA public event',start:stamp(due),end:stamp(eventEnd),description:'QA event details',location:'QA room'};
    await student('work/create-event',eventBody,403);
    await owner('work/create-event',{...eventBody,orgId:randomUUID()},403);
    check((await owner('work/create-event',eventBody)).result===eventId,'Event publication');
    const consultation={...eventBody,eventId:consultationId,kind:'consultation',title:'QA consultation'};
    check((await owner('work/create-event',consultation)).result===consultationId,'Consultation publication');
    const eventReplays=await Promise.all([1,2].map(()=>owner('work/create-event',consultation)));
    check(eventReplays.every(x=>x.result===consultationId),'Consultation publication replay');
    await owner('work/create-event',{...consultation,title:'Different consultation'},409);
    check(sql("select count(*) from brief.audit_events where org_id='"+orgId+"' and object_id='"+consultationId+"' and action='event.publish';",'publish replay')==='1','Duplicate publication audit');
    await owner('work/create-event',{...eventBody,eventId:randomUUID(),end:stamp(due)},400);
    await owner('work/create-event',{...consultation,eventId:eventId},409);
    check(sql("select count(*) from brief.announcements where org_id='"+orgId+"' and id='"+eventId+"';",'rollback announcement')==='0','Failed event left announcement');
    check(sql("select count(*) from brief.events e join brief.announcements a on (a.org_id,a.id)=(e.org_id,e.announcement_id) where e.org_id='"+orgId+"' and e.id='"+consultationId+"';",'linked announcement')==='1','Consultation announcement missing');
    const events=(await student('work/events',range)).result;
    check(events.length===2&&events.some(x=>x.id===consultationId&&x.has_announcement)&&events.some(x=>x.id===eventId&&!x.has_announcement),'Published events');
    const firstEvent=(await student('work/events',{...range,pageSize:1})).result;
    const nextEvent=(await student('work/events',{...range,pageSize:1,after:firstEvent[0].id})).result;
    check(nextEvent.length===1&&nextEvent[0].id!==firstEvent[0].id,'Event paging');
    await student('work/events',{...range,orgId:randomUUID()},403);
    await student('work/events',{...range,end:'2099-01-01T00:00:00Z'},400);
    console.log('PASS scoped event publication, transactional consultation announcement, rollback and keyset');
    const signupId=randomUUID(),future=new Date(Math.floor(Date.now()/1000)*1000+86400000);
    const signupEvent={...eventBody,eventId:signupId,title:'QA limited event',start:stamp(future),end:stamp(new Date(+future+3600000)),capacity:1};
    await owner('work/create-event',{...signupEvent,capacity:0},400);
    await owner('work/create-event',signupEvent);
    const signupPayload={orgId,eventId:signupId};
    await student('work/signup-event',{...signupPayload,eventId:randomUUID()},403);
    await student('work/signup-event',{...signupPayload,orgId:randomUUID()},403);
    const signupRace=await Promise.all([student,owner].map(c=>c('work/signup-event',signupPayload,[200,409])));
    check(signupRace.filter(x=>x.result?.registered===true).length===1&&signupRace.filter(x=>x.error==='event_full').length===1,'Event capacity race');
    const winner=signupRace[0].result?student:owner;
    check((await winner('work/signup-event',signupPayload)).result.signup_count===1,'Idempotent event signup');
    check(sql("select count(*) from brief.event_signups where org_id='"+orgId+"' and event_id='"+signupId+"';",'signup count')==='1','Duplicate event signup');
    check(sql("select count(*) from brief.audit_events where org_id='"+orgId+"' and object_id='"+signupId+"' and action='event.signup';",'signup audit')==='1','Duplicate signup audit');
    console.log('PASS concurrent capacity, idempotent event registration and audit');
    const loser=winner===student?owner:student;
    const firstRoster=(await owner('work/event-participants',signupPayload)).result;
    check(firstRoster.length===1&&firstRoster[0].user_id===(winner===student?studentId:ownerId),'Initial roster');
    check(Object.keys(firstRoster[0]).sort().join(',')==='display_name,registered_at,user_id','Roster minimization');
    await student('work/event-participants',signupPayload,403);
    await owner('work/event-participants',{...signupPayload,orgId:randomUUID()},403);
    await owner('work/event-participants',{...signupPayload,pageSize:21},400);
    await owner('work/event-participants',{...signupPayload,after:randomUUID()},400);
    check((await loser('work/withdraw-event',signupPayload)).result.signup_count===1,'Cannot withdraw another participant');
    const withdrawals=await Promise.all([1,2].map(()=>winner('work/withdraw-event',signupPayload)));
    check(withdrawals.every(x=>x.result.registered===false&&x.result.signup_count===0),'Concurrent idempotent withdrawal');
    check(sql("select count(*) from brief.event_signups where org_id='"+orgId+"' and event_id='"+signupId+"' and withdrawn_at is not null;",'withdrawn history')==='1','Withdrawn row retained');
    check(sql("select count(*) from brief.audit_events where org_id='"+orgId+"' and object_id='"+signupId+"' and action='event.withdraw';",'withdraw audit')==='1','Duplicate withdrawal audit');
    check((await loser('work/signup-event',signupPayload)).result.signup_count===1,'Released place reusable');
    await winner('work/signup-event',signupPayload,409);
    await loser('work/withdraw-event',signupPayload);
    check((await winner('work/signup-event',signupPayload)).result.signup_count===1,'Reactivation of existing signup');
    check((await owner('work/event-participants',{...signupPayload,after:firstRoster[0].user_id})).result.length===0,'Roster keyset');
    console.log('PASS withdrawal, reusable capacity, reactivation, history and scoped roster');
    const announcementId=randomUUID(),legacyAnnouncement=randomUUID();
    const announcement={orgId,announcementId,title:'QA separate announcement',description:'QA notice body'};
    sql("insert into brief.announcements(org_id,id,title,body) values ('"+orgId+"','"+legacyAnnouncement+"','Legacy private','QA hidden');",'unclassified notice');
    await student('work/create-announcement',announcement,403);
    await owner('work/create-announcement',{...announcement,description:''},400);
    check((await owner('work/create-announcement',announcement)).result===announcementId,'Standalone announcement publication');
    const feed=(await student('work/announcements',{orgId})).result;
    check(feed.length===2&&feed.some(x=>x.id===consultationId&&x.event_start)&&feed.some(x=>x.id===announcementId)&&feed.every(x=>x.acknowledged_at===null),'Scoped unread feed');
    const feedPage=(await student('work/announcements',{orgId,pageSize:1})).result;
    const feedNext=(await student('work/announcements',{orgId,pageSize:1,after:feedPage[0].id})).result;
    check(feedNext.length===1&&feedNext[0].id!==feedPage[0].id,'Announcement keyset');
    await student('work/announcements',{orgId,after:legacyAnnouncement},400);
    await student('work/announcements',{orgId:randomUUID()},403);
    await student('work/acknowledge-announcement',{orgId,announcementId:legacyAnnouncement},403);
    const receipt={orgId,announcementId:consultationId};
    const acknowledgements=await Promise.all([1,2].map(()=>student('work/acknowledge-announcement',receipt)));
    check(acknowledgements[0].result.acknowledged_at&&acknowledgements[0].result.acknowledged_at===acknowledgements[1].result.acknowledged_at,'Stable receipt timestamp');
    check((await student('work/announcements',{orgId})).result.find(x=>x.id===consultationId).acknowledged_at,'Receipt persisted');
    check((await owner('work/announcements',{orgId})).result.find(x=>x.id===consultationId).acknowledged_at===null,'Receipt must be personal');
    check(sql("select count(*) from brief.audit_events where org_id='"+orgId+"' and object_id='"+consultationId+"' and action='announcement.acknowledge';",'ack audit')==='1','Duplicate acknowledgement audit');
    console.log('PASS published announcements, keyset, explicit personal receipt and concurrent replay');
    const privateId=randomUUID(),studentNoticeId=randomUUID(),badNoticeId=randomUUID();
    const privateNotice={...announcement,announcementId:privateId,title:'QA owner notice',recipients:[ownerId]};
    await owner('work/create-announcement',{...privateNotice,announcementId:badNoticeId,recipients:[]},400);
    await owner('work/create-announcement',{...privateNotice,announcementId:badNoticeId,recipients:[ownerId,ownerId]},400);
    await owner('work/create-announcement',{...privateNotice,announcementId:badNoticeId,recipients:[randomUUID()]},400);
    check(sql("select count(*) from brief.announcements where org_id='"+orgId+"' and id='"+badNoticeId+"';",'bad recipients rollback')==='0','Invalid recipient published');
    await student('work/create-announcement',privateNotice,403);
    const noticeReplays=await Promise.all([1,2].map(()=>owner('work/create-announcement',privateNotice)));
    check(noticeReplays.every(x=>x.result===privateId),'Addressed publication replay');
    await owner('work/create-announcement',{...privateNotice,recipients:[studentId]},409);
    check(sql("select count(*) from brief.announcement_recipients where org_id='"+orgId+"' and announcement_id='"+privateId+"';",'recipient replay')==='1','Duplicate or changed audience');
    check(!(await student('work/announcements',{orgId})).result.some(x=>x.id===privateId),'Targeted announcement leak');
    await student('work/announcements',{orgId,after:privateId},400);
    check((await student('work/announcement-detail',{orgId,announcementId:privateId})).result.length===0,'Targeted detail leak');
    check((await owner('work/announcement-detail',{orgId,announcementId:privateId})).result[0].id===privateId,'Authorized point announcement');
    await student('work/acknowledge-announcement',{orgId,announcementId:privateId},403);
    await owner('work/acknowledge-announcement',{orgId,announcementId:privateId});
    await owner('work/create-announcement',{...privateNotice,announcementId:studentNoticeId,title:'QA student notice',recipients:[studentId]});
    const ownSent=(await owner('work/announcements',{orgId})).result.find(x=>x.id===studentNoticeId);
    check(ownSent&&!ownSent.can_acknowledge&&!ownSent.acknowledged_at,'Sender not a recipient');
    await owner('work/acknowledge-announcement',{orgId,announcementId:studentNoticeId},403);
    check((await student('work/announcements',{orgId})).result.some(x=>x.id===studentNoticeId&&x.can_acknowledge),'Recipient feed');
    await student('work/acknowledge-announcement',{orgId,announcementId:studentNoticeId});
    console.log('PASS explicit announcement recipients, sender view, cursor isolation and receipt permissions');
    const exact=(await student('work/task-detail',{orgId,taskId})).result;
    check(exact.length===1&&exact[0].id===taskId,'Scoped task detail');
    check((await student('work/task-detail',{orgId,taskId:hiddenTask})).result.length===0,'Private task detail leak');
    check((await student('work/project-detail',{orgId,projectId})).result[0].id===projectId,'Scoped project detail');
    check((await owner('work/projects',{orgId,directionId:randomUUID()})).result.length===0,'Direction filter before page');
    check((await student('work/tasks',{orgId,reviewOnly:true})).result.every(x=>x.can_review&&x.state==='review'),'Review queue permissions');
    console.log('PASS work context point reads, direction filter and scoped review queue');
    await ui.owner.openWork('Проекты');
    await ui.owner.workCreateProject('QA UI Project');
    await ui.owner.workProjectContext('QA UI Project');
    await ui.owner.workGeometry();
    await ui.owner.workLoadRecovery();
    await ui.owner.workCreateTask('QA UI Task',studentId);
    await ui.student.openWork('Поручения');
    await ui.student.workCalendar('QA calendar deadline');
    await ui.student.workEvent('QA consultation');
    await ui.student.workAnnouncement('QA separate announcement');
    await ui.student.workCalendarGeometry();
    await ui.student.workCalendarRecovery();
    check((await student('work/announcements',{orgId})).result.find(x=>x.id===announcementId).acknowledged_at,'UI acknowledgement persisted');
    await ui.student.workMyTasks();
    await ui.student.workFilterBoard('QA UI Task');
    await ui.student.workKeyboardDetail('QA UI Task');
    await ui.student.workAction('QA UI Task','Принять','В работе');
    await ui.student.workAction('QA UI Task','На проверку','На проверке');
    await ui.owner.openWork('Поручения');
    await ui.owner.workReviewQueue('QA UI Task');
    await ui.owner.workAction('QA UI Task','Вернуть','В работе');
    check(sql("select count(*) from brief.tasks where org_id='"+orgId+"' and title='QA UI Task' and state='in_progress';",'returned task')==='1','Returned task persisted');
    // Deliberately leave the student's old list open. The task dialog must fetch the new version.
    await ui.student.workAction('QA UI Task','На проверку','На проверке');
    console.log('PASS cross-session fresh task detail after return without list reload');
    await ui.owner.workReviewQueue('QA UI Task');
    await ui.owner.workAction('QA UI Task','Одобрить','Выполнена');
    check(sql("select count(*) from brief.tasks where org_id='"+orgId+"' and title='QA UI Task' and state='done';",'UI persisted task')==='1','UI task not persisted');
    await ui.owner.returnRegistration();
    await ui.student.returnRegistration();
    console.log('PASS connected work UI in real Chrome, creation, independent session, transitions and DB persistence');
    const lifeId=randomUUID(),life={...signupEvent,eventId:lifeId,kind:'consultation',title:'QA lifecycle',capacity:2};
    await owner('work/create-event',life);
    await student('work/signup-event',{orgId,eventId:lifeId});
    await student('work/acknowledge-announcement',{orgId,announcementId:lifeId});
    const change={...life,title:'QA moved consultation',version:1};
    await student('work/change-event',change,403);
    await owner('work/change-event',{...change,capacity:0},400);
    const changed=(await owner('work/change-event',change)).result;
    check(changed.version===2,'Event version');
    await student('work/withdraw-event',{orgId,eventId:lifeId,version:1},409);
    await student('work/signup-event',{orgId,eventId:lifeId,version:1},409);
    check((await student('work/signup-event',{orgId,eventId:lifeId,version:2})).result.registered,'Current version replay');
    const fresh=(await student('work/event-detail',{orgId,eventId:lifeId})).result;
    check(fresh.length===1&&fresh[0].version===2&&fresh[0].title===change.title&&fresh[0].registered,'Fresh event point read');
    await student('work/set-reminder-preference',{orgId,minutes:15});
    const exported=(await student('work/export-event',{orgId,eventId:lifeId})).result;
    check(exported.filename==='brief-event.ics'&&exported.content.includes('SUMMARY:QA moved consultation\r\n')&&exported.content.includes('SEQUENCE:2\r\n')&&exported.content.includes('TRIGGER:-PT15M\r\n'),'Authorized calendar file');
    check(exported.content.includes('DTSTART:'+life.start.replace(/[-:]/g,'')+'\r\n')&&!exported.content.includes('ATTENDEE:'),'UTC and minimal export');
    await owner('work/export-event',{orgId,eventId:lifeId},403);
    await student('work/export-event',{orgId:randomUUID(),eventId:lifeId},403);
    await student('work/set-reminder-preference',{orgId,minutes:0});
    check(!(await student('work/export-event',{orgId,eventId:lifeId})).result.content.includes('VALARM'),'Disabled alarm');
    await student('work/set-reminder-preference',{orgId,minutes:60});
    check((await student('work/announcement-detail',{orgId,announcementId:lifeId})).result.length===0,'Superseded notice detail hidden');
    check((await student('work/event-detail',{orgId,eventId:randomUUID()})).result.length===0,'Unknown event point read');
    await student('work/event-detail',{orgId:randomUUID(),eventId:lifeId},403);
    await owner('work/change-event',change,409);
    const current=(await student('work/announcements',{orgId})).result.find(x=>x.title.includes('QA moved consultation'));
    check(current&&current.id!==lifeId&&current.acknowledged_at===null,'New consultation notice requires acknowledgement');
    await student('work/acknowledge-announcement',{orgId,announcementId:lifeId},403);
    check(sql("select count(*) from brief.announcement_reads where org_id='"+orgId+"' and announcement_id='"+lifeId+"';",'old receipt')==='1','Original receipt retained');
    await student('work/cancel-event',{orgId,eventId:lifeId,version:2},403);
    await owner('work/cancel-event',{orgId,eventId:lifeId,version:1},409);
    const cancelled=(await owner('work/cancel-event',{orgId,eventId:lifeId,version:2})).result;
    check(cancelled.version===3&&cancelled.cancelled_at,'Cancellation');
    const cancelledDetail=(await student('work/event-detail',{orgId,eventId:lifeId})).result[0];
    check(cancelledDetail.version===3&&cancelledDetail.cancelled_at&&!cancelledDetail.can_signup,'Current cancelled detail');
    await student('work/export-event',{orgId,eventId:lifeId},403);
    console.log('PASS personal calendar export, UTC, alarm preference and cancelled denial');
    console.log('PASS calendar and announcement point reads, scoped audience and current version');
    check((await owner('work/create-event',life)).result===lifeId,'Original publication receipt survives cancellation');
    check(sql("select count(*) from brief.events where org_id='"+orgId+"' and id='"+lifeId+"' and cancelled_at is not null and version=3;",'replay after cancel')==='1','Replay reopened cancelled event');
    console.log('PASS publication replay, audience conflict and immutable receipt after cancellation');
    check((await owner('work/cancel-event',{orgId,eventId:lifeId,version:2})).result.cancelled_at===cancelled.cancelled_at,'Idempotent cancellation');
    await student('work/signup-event',{orgId,eventId:lifeId},400);
    await student('work/withdraw-event',{orgId,eventId:lifeId},400);
    const lifeRange={orgId,start:stamp(new Date(+future-3600000)),end:stamp(new Date(+future+7200000))};
    const cancelledRow=(await student('work/events',lifeRange)).result.find(x=>x.id===lifeId);
    check(cancelledRow?.cancelled_at&&cancelledRow.signup_count===1&&!cancelledRow.can_signup,'Cancelled calendar state and retained signups');
    check((await student('work/announcements',{orgId})).result.some(x=>x.title.includes('Отмена консультации')&&x.acknowledged_at===null&&!x.event_start),'Cancellation notice');
    check(sql("select count(*) from brief.audit_events where org_id='"+orgId+"' and object_id='"+lifeId+"' and action='event.cancel';",'cancel audit')==='1','Duplicate cancellation audit');
    console.log('PASS event version, cancellation, retained signup and new consultation notice');
    const reminderId=randomUUID(),soon=new Date(Math.floor(Date.now()/1000)*1000+600000);
    const reminderEvent={...signupEvent,eventId:reminderId,title:'QA reminder event',start:stamp(soon),end:stamp(new Date(+soon+3600000)),capacity:2};
    await owner('work/create-event',reminderEvent);
    check((await student('work/event-reminders',{orgId})).result.minutes===60,'Reminder default');
    check(!(await student('work/event-reminders',{orgId})).result.items.some(x=>x.id===reminderId),'No signup no reminder');
    await ui.student.openWork('Мой день');
    await ui.student.workSignupExport(reminderId,reminderEvent.title,reminderEvent.start);
    await ui.student.returnRegistration();
    check((await student('work/event-detail',{orgId,eventId:reminderId})).result[0].registered,'Browser signup persisted');
    await student('work/set-reminder-preference',{orgId,minutes:16},400);
    await student('work/set-reminder-preference',{orgId,minutes:0,userId:ownerId});
    check((await student('work/event-reminders',{orgId})).result.items.length===0,'Reminders disabled');
    check((await owner('work/event-reminders',{orgId})).result.minutes===60,'Preference isolated');
    await student('work/set-reminder-preference',{orgId,minutes:15});
    check((await student('work/event-reminders',{orgId})).result.items.some(x=>x.id===reminderId&&x.version===1),'Due reminder');
    await owner('work/acknowledge-reminder',{orgId,eventId:reminderId,version:1},403);
    await student('work/event-reminders',{orgId:randomUUID()},403);
    const readReminder={orgId,eventId:reminderId,version:1};
    const receipts=await Promise.all([1,2].map(()=>student('work/acknowledge-reminder',readReminder)));
    check(receipts[0].result.seen_at===receipts[1].result.seen_at,'Concurrent reminder replay');
    check(!(await student('work/event-reminders',{orgId})).result.items.some(x=>x.id===reminderId),'Reminder read hidden');
    await owner('work/change-event',{...reminderEvent,title:'QA updated reminder',version:1});
    await student('work/acknowledge-reminder',readReminder,409);
    check((await student('work/event-reminders',{orgId})).result.items.some(x=>x.id===reminderId&&x.version===2),'New event version reminder');
    await ui.student.openWork('Мой день');
    await ui.student.workReminder('QA updated reminder',reminderId);
    await ui.student.returnRegistration();
    check(!(await student('work/event-reminders',{orgId})).result.items.some(x=>x.id===reminderId),'Browser reminder acknowledgement persisted');
    await owner('work/change-event',{...reminderEvent,title:'QA third reminder',version:2});
    await student('work/withdraw-event',{orgId,eventId:reminderId});
    check(!(await student('work/event-reminders',{orgId})).result.items.some(x=>x.id===reminderId),'Withdrawal hides reminder');
    await student('work/signup-event',{orgId,eventId:reminderId});
    await owner('work/cancel-event',{orgId,eventId:reminderId,version:3});
    check(!(await student('work/event-reminders',{orgId})).result.items.some(x=>x.id===reminderId),'Cancellation hides reminder');
    check(sql("select count(*) from brief.audit_events where org_id='"+orgId+"' and object_id='"+reminderId+"' and action='event.reminder.seen';",'reminder receipt audit')==='2','Duplicate receipt audit');
    await student('work/set-reminder-preference',{orgId,minutes:60});
    console.log('PASS event reminders, personal settings, version, replay, browser receipt, withdrawal and cancellation');
    const deliveryId=randomUUID();
    const deliveryEvent={...reminderEvent,eventId:deliveryId,title:'QA transport reminder'};
    await owner('work/create-event',deliveryEvent);
    await student('work/signup-event',{orgId,eventId:deliveryId});
    await student('work/set-reminder-preference',{orgId,minutes:15});
    const deliveryCount=()=>Number(sql("select count(*) from brief.event_delivery_attempts where event_id='"+deliveryId+"' and delivered_at is not null;",'delivery receipt'));
    const deliveryToken=join(dir,'reminder-delivery-token');
    const studentToken=student.qaAccessToken();
    check(typeof studentToken==='string'&&studentToken.length>30,'Missing student transport token');
    writeFileSync(deliveryToken,studentToken,{mode:0o600});
    const deliveryPort=await availablePort();
    await start('brief-auth',{
      PORT:String(deliveryPort),BRIEF_AUTH_MODE:'integration',BRIEF_SYNTHETIC_ONLY:'true',
      BRIEF_AUTH_URL:provider,BRIEF_ORIGIN:origin,BRIEF_ORG_ID:orgId,
      BRIEF_AUTH_CA_FILE:join(dir,'ca.pem'),BRIEF_AUTH_PUBLIC_KEY:'local-gateway',
      BRIEF_REMINDER_DELIVERY:'synthetic',BRIEF_REMINDER_TOKEN_FILE:deliveryToken,BRIEF_REMINDER_TEST_SECONDS:'1',
    },deliveryPort,'/api/config');
    const deliveryProcess=running.at(-1);
    const waitDelivery=async(predicate,label)=>{
      for(let i=0;i<100;i++){if(predicate())return;await delay(100)}
      check(false,label);
    };
    try{
      await delay(1500);
      check(reminderDeliveryRequests===0,'Delivered without opt-in');
      reminderLoseReply=true;
      sql("insert into brief.event_delivery_opt_in values ('"+orgId+"','"+studentId+"');",'synthetic consent');
      await waitDelivery(()=>[...reminderDeliveries.values()].some(x=>x.title===deliveryEvent.title),'No external transport attempt');
      // Force lease expiry in the isolated fixture to test a lost receipt retry.
      await delay(300);
      check(deliveryCount()===0,'Failed transport marked complete');
      sql("update brief.event_delivery_attempts set lease_until=clock_timestamp()-interval '1 second' where event_id='"+deliveryId+"';",'retry lease');
      await waitDelivery(()=>deliveryCount()===1,'No transport receipt');
      check([...reminderDeliveries.values()].filter(x=>x.title===deliveryEvent.title).length===1,'Duplicate external delivery');
      check(reminderDeliveryRequests>=2,'Lost receipt was not retried');
      check((await student('work/event-reminders',{orgId})).result.items.some(x=>x.id===deliveryId),'Transport must not mark personal receipt');
      await student('work/withdraw-event',{orgId,eventId:deliveryId});
      await owner('work/change-event',{...deliveryEvent,title:'QA withdrawn transport',version:1});
      await delay(1600);
      check(![...reminderDeliveries.values()].some(x=>x.title==='QA withdrawn transport'),'Transport sent after withdrawal');
      await owner('work/cancel-event',{orgId,eventId:deliveryId,version:2});
      console.log('PASS external synthetic TLS reminder transport, opt-in, lost receipt retry, deduplication and separate personal receipt');
    }finally{
      deliveryProcess.kill();
      writeFileSync(deliveryToken,'');
      await student('work/set-reminder-preference',{orgId,minutes:60});
    }
    const templateId=randomUUID(),otherTemplateId=randomUUID();
    const tpl={orgId,templateId,kind:'consultation',title:'QA reusable consultation',description:'QA template body',location:'QA room',capacity:2,durationMinutes:60};
    await student('work/save-event-template',tpl,403);
    await student('work/event-templates',{orgId},403);
    await owner('work/save-event-template',{...tpl,durationMinutes:1441},400);
    check((await owner('work/save-event-template',tpl)).result===templateId,'Template saved');
    check((await owner('work/save-event-template',tpl)).result===templateId,'Template replay');
    await owner('work/save-event-template',{...tpl,title:'QA conflict'},409);
    await owner('work/save-event-template',{...tpl,templateId:otherTemplateId});
    const tp=(await owner('work/event-templates',{orgId,pageSize:1})).result;
    const tn=(await owner('work/event-templates',{orgId,pageSize:1,after:tp[0].id})).result;
    check(tp.length===1&&tn.length===1&&tp[0].id!==tn[0].id,'Template pagination');
    await owner('work/event-templates',{orgId,after:randomUUID()},400);
    await owner('work/event-templates',{orgId:randomUUID()},403);
    check(sql("select count(*) from brief.events where org_id='"+orgId+"' and id='"+templateId+"';",'template isolation')==='0','Template must not publish an event');
    const instantiated=randomUUID();
    await owner('work/create-event',{...signupEvent,eventId:instantiated,title:tpl.title,kind:tpl.kind,description:tpl.description,location:tpl.location,capacity:tpl.capacity});
    await student('work/archive-event-template',{orgId,templateId},403);
    await owner('work/archive-event-template',{orgId,templateId});
    await owner('work/archive-event-template',{orgId,templateId});
    check(!(await owner('work/event-templates',{orgId})).result.some(x=>x.id===templateId),'Archived template hidden');
    check(sql("select count(*) from brief.events where org_id='"+orgId+"' and id='"+instantiated+"';",'event after archive')==='1','Archive must not change events');
    check(sql("select count(*) from brief.audit_events where org_id='"+orgId+"' and object_id='"+templateId+"' and action='event.template.archive';",'archive audit')==='1','Archive audit replay');
    console.log('PASS template permissions, replay, keyset, independent event publication and archive');
    check((await student('work/get-timezone',{orgId})).result.zone===null,'Automatic timezone default');
    await student('work/set-timezone',{orgId,zone:'Invalid/Zone'},400);
    await student('work/set-timezone',{orgId,zone:'Asia/Barnaul',userId:ownerId});
    check((await student('work/get-timezone',{orgId})).result.zone==='Asia/Barnaul','Own timezone saved');
    check((await owner('work/get-timezone',{orgId})).result.zone===null,'Other account preference isolated');
    await student('work/get-timezone',{orgId:randomUUID()},403);
    await student('work/set-timezone',{orgId,zone:null});
    check((await student('work/get-timezone',{orgId})).result.zone===null,'Automatic timezone restored');
    console.log('PASS account timezone isolation, IANA validation and reset');
    sql("insert into brief.member_details(org_id,user_id,group_name) values ('"+orgId+"','"+studentId+"','QA group') on conflict(org_id,user_id) do update set group_name=excluded.group_name;",'synthetic timetable group');
    const lesson={day:1,start:'09:00',end:'10:30',title:'QA lesson',location:'QA room'};
    const timetable={orgId,group:'QA group',week:'2026-12-14',entries:[lesson]};
    const previewRequest={orgId,group:'QA group',week:'2026-12-14',source:'https://www.asu.ru/timetable/students/7/1/'};
    const beforePreview=timetableRequests;
    await student('work/preview-timetable',previewRequest,403);
    check(timetableRequests===beforePreview,'Forbidden preview contacted source');
    const preview=(await owner('work/preview-timetable',previewRequest)).result;
    check(timetableRequests===beforePreview+1,'Rust did not fetch loopback calendar');
    check(preview.entries.length===1&&Object.keys(lesson).every(k=>preview.entries[0][k]===lesson[k]),'Parsed source preview mismatch');
    check(!JSON.stringify(preview).includes('QA private label'),'Source description leaked');
    await owner('work/preview-timetable',{...previewRequest,group:'Another group'},422);
    await owner('work/preview-timetable',{...previewRequest,source:'https://example.invalid/'},400);
    await owner('work/preview-timetable',{...previewRequest,week:'2026-12-15'},400);
    await student('work/import-timetable',timetable,403);
    await owner('work/import-timetable',{...timetable,entries:[lesson,lesson]},400);
    await owner('work/import-timetable',{...timetable,week:'2026-12-15'},400);
    check(/^[0-9a-f]{64}$/.test(preview.revision)&&preview.previousCount===0,'Missing timetable revision');
    check(preview.diff.added===1&&preview.diff.removed===0&&preview.diff.retained===0,'Initial preview diff');
    await student('work/refresh-timetable',{...previewRequest,confirmed:true},403);
    await owner('work/refresh-timetable',previewRequest,400);
    check((await owner('work/refresh-timetable',{...previewRequest,confirmed:true})).result.status==='requires_review','No automatic initial import');
    await student('work/import-timetable',{...timetable,confirmed:true,expectedRevision:preview.revision},403);
    await owner('work/import-timetable',{...timetable,expectedRevision:preview.revision},400);
    check((await owner('work/import-timetable',{...timetable,entries:preview.entries,confirmed:true,expectedRevision:preview.revision})).result.activated===1,'Timetable imported from preview');
    await owner('work/import-timetable',{...timetable,confirmed:true,expectedRevision:preview.revision},409);
    check((await owner('work/import-timetable',timetable)).result.activated===0,'Timetable replay');
    const trange={orgId,start:'2026-12-13T17:00:00Z',end:'2026-12-20T17:00:00Z'};
    const lessons=(await student('work/timetable',trange)).result;
    check(lessons.length===1&&Date.parse(lessons[0].starts_at)===Date.parse('2026-12-14T02:00:00Z'),'Campus timezone conversion');
    check((await owner('work/timetable',trange)).result.length===0,'Group isolation');
    await owner('work/timetable',{...trange,after:lessons[0].id},400);
    await student('work/timetable',{...trange,orgId:randomUUID()},403);
    const corrected={...timetable,entries:[{...lesson,location:'QA updated room'}]};
    const currentPreview=(await owner('work/preview-timetable',previewRequest)).result;
    check(currentPreview.previousCount===1&&currentPreview.revision!==preview.revision,'Revision did not advance');
    check(currentPreview.diff.added===0&&currentPreview.diff.removed===0&&currentPreview.diff.retained===1,'Unchanged preview diff');
    const refreshRequest={...previewRequest,confirmed:true};
    check((await owner('work/refresh-timetable',refreshRequest)).result.status==='unchanged','No duplicate on safe refresh');
    const extraEvent=(start,end)=>[
      'BEGIN:VEVENT','DTSTART;TZID=Asia/Krasnoyarsk:20261214T'+start,
      'DTEND;TZID=Asia/Krasnoyarsk:20261214T'+end,'UID:QA-2',
      'LOCATION:QA room','STATUS:CONFIRMED','SUMMARY:QA extra lesson','END:VEVENT',''
    ].join('\r\n');
    timetableSourceExtra=extraEvent('093000','100000');
    check((await owner('work/refresh-timetable',refreshRequest)).result.status==='requires_review','Overlap must be reviewed');
    timetableSourceExtra=extraEvent('120000','133000');
    const additive=(await owner('work/refresh-timetable',refreshRequest)).result;
    check(additive.status==='updated'&&additive.activated===1&&additive.retired===0,'Safe additive refresh');
    check(additive.provenance.method==='synthetic'&&additive.provenance.source===previewRequest.source+'?file=1.ics'&&Number.isFinite(Date.parse(additive.provenance.checked_at)),'Source provenance');
    const observed=(await owner('work/preview-timetable',previewRequest)).result.lastProvenance;
    check(observed.source===additive.provenance.source&&observed.checked_at===additive.provenance.checked_at,'Persisted source provenance');
    check((await owner('work/refresh-timetable',refreshRequest)).result.status==='unchanged','Additive replay');
    const lastGood=(await owner('work/preview-timetable',previewRequest)).result.lastProvenance;
    timetableSourceExtra='';
    check((await owner('work/refresh-timetable',refreshRequest)).result.status==='requires_review','Missing lesson cannot be retired automatically');
    check((await owner('work/preview-timetable',previewRequest)).result.lastProvenance.checked_at===lastGood.checked_at,'Rejected update advanced provenance');
    check((await student('work/timetable',trange)).result.length===2,'Safe refresh preserves missing lesson');
    const reviewAfterAdd=(await owner('work/preview-timetable',previewRequest)).result;
    check(reviewAfterAdd.diff.removed===1,'Removal visible in preview');
    check((await owner('work/import-timetable',{...timetable,confirmed:true,expectedRevision:reviewAfterAdd.revision})).result.retired===1,'Moderator can review removal');
    console.log('PASS safe source refresh, no initial import, overlap denial, additive replay and deletion protection');
    const replacement=(await owner('work/import-timetable',{...corrected,confirmed:true,expectedRevision:currentPreview.revision})).result;
    await owner('work/import-timetable',{...timetable,confirmed:true,expectedRevision:currentPreview.revision},409);
    check(replacement.activated===1&&replacement.retired===1,'Atomic weekly replacement');
    const changedPreview=(await owner('work/preview-timetable',previewRequest)).result;
    check(changedPreview.diff.added===1&&changedPreview.diff.removed===1&&changedPreview.diff.retained===0,'Changed preview diff');
    console.log('PASS timetable preview diff and concurrent review protection');
    check((await student('work/timetable',trange)).result.length===1,'No duplicate after replacement');
    const table='| День | Начало | Конец | Название | Аудитория |\n| --- | --- | --- | --- | --- |\n| Понедельник | 09:00 | 10:30 | QA lesson | QA updated room |';
    const extracted={orgId,group:'QA group',week:'2026-12-14',table,confirmed:true};
    await student('work/import-timetable',extracted,403);
    check((await owner('work/import-timetable',extracted)).result.activated===0,'Parsed timetable replay');
    for(const invalid of ['404 Not Found',table+'\nUnexpected partial content',table.replace('09:00','29:00')]){
      await owner('work/import-timetable',{...extracted,table:invalid},400);
    }
    await owner('work/import-timetable',{...extracted,confirmed:false},400);
    timetableSourceStatus=404;
    await owner('work/preview-timetable',previewRequest,502);
    timetableSourceStatus=200;
    const preserved=(await student('work/timetable',trange)).result;
    console.log('PASS synthetic TLS calendar source, preview, role isolation, import and upstream 404 preservation');
    check(preserved.length===1&&preserved[0].location==='QA updated room','Failed extraction preserved last good week');
    console.log('PASS Rust extracted table import, rejected error page and partial parse, retained last good snapshot');
    console.log('PASS timetable import, campus timezone, group isolation, replay and replacement');
    check((await owner('work/preview-timetable',previewRequest)).result.lastProvenance.method==='manual','Manual import provenance');
    await owner('work/import-timetable',{...timetable,source:'https://example.invalid/'},400);
    console.log('PASS timetable provenance, scoped source, server timestamp and last-good preservation');

    // Exercise a real periodic Rust process against the isolated Auth and DB.
    // Use the current campus week so the regression test is date-independent.
    const campus=new Date(Date.now()+7*3600000);
    campus.setUTCHours(0,0,0,0);
    campus.setUTCDate(campus.getUTCDate()-(campus.getUTCDay()+6)%7);
    const workerWeek=campus.toISOString().slice(0,10), workerDate=workerWeek.replaceAll('-','');
    const workerGroup='QA worker';
    const workerCalendar=syntheticCalendar.replace('QA group',workerGroup).replaceAll('20261214',workerDate);
    const workerExtra=extraEvent('120000','133000').replaceAll('20261214',workerDate);
    const workerPayload={...timetable,group:workerGroup,week:workerWeek};
    const workerCount=()=>Number(sql("select count(*) from brief.group_timetable where org_id='"+orgId+"' and group_name='QA worker' and active;",'worker count'));
    const waitFor=async(predicate,label)=>{
      for(let i=0;i<100;i++){if(predicate())return;await delay(100)}
      check(false,label);
    };
    timetableSourceCalendar=workerCalendar;
    timetableSourceExtra=workerExtra;
    const tokenFile=join(dir,'timetable-sync-token');
    const accessToken=owner.qaAccessToken();
    check(typeof accessToken==='string'&&accessToken.length>30,'Missing synthetic worker token');
    writeFileSync(tokenFile,accessToken,{mode:0o600});
    const workerPort=await availablePort();
    const workerStart=timetableRequests;
    await start('brief-auth',{
      PORT:String(workerPort),BRIEF_AUTH_MODE:'integration',BRIEF_SYNTHETIC_ONLY:'true',
      BRIEF_AUTH_URL:provider,BRIEF_ORIGIN:origin,BRIEF_ORG_ID:orgId,
      BRIEF_AUTH_CA_FILE:join(dir,'ca.pem'),BRIEF_AUTH_PUBLIC_KEY:'local-gateway',
      BRIEF_TIMETABLE_SOURCE:'synthetic',BRIEF_TIMETABLE_SYNC:JSON.stringify({group:workerGroup,source:previewRequest.source}),
      BRIEF_TIMETABLE_SYNC_TOKEN_FILE:tokenFile,BRIEF_TIMETABLE_SYNC_TEST_SECONDS:'1',
    },workerPort,'/api/config');
    const workerProcess=running.at(-1);
    try{
      await waitFor(()=>timetableRequests>=workerStart+2,'Periodic source requests missing');
      check(workerCount()===0,'Worker made an unreviewed first publication');
      await owner('work/import-timetable',workerPayload);
      await waitFor(()=>workerCount()===2,'Periodic worker failed to add a lesson');
      const replayStart=timetableRequests;
      await waitFor(()=>timetableRequests>=replayStart+2,'Periodic worker did not repeat');
      check(workerCount()===2,'Worker replay duplicated lessons');
      timetableSourceExtra='';
      const removalStart=timetableRequests;
      await waitFor(()=>timetableRequests>=removalStart+2,'Worker did not fetch shortened source');
      check(workerCount()===2,'Worker removed a lesson');
      timetableSourceStatus=404;
      const failureStart=timetableRequests;
      await waitFor(()=>timetableRequests>=failureStart+2,'Worker did not encounter source failure');
      check(workerCount()===2,'Worker lost last good schedule');
      writeFileSync(tokenFile,'invalid');
      await delay(1200);
      const deniedStart=timetableRequests;
      await delay(2200);
      check(timetableRequests===deniedStart&&workerCount()===2,'Worker used invalid credential');
      console.log('PASS periodic Rust timetable worker, reviewed seed, additive replay, missing lesson, 404 and invalid credential');
    }finally{
      workerProcess.kill();
      writeFileSync(tokenFile,'');
      timetableSourceStatus=200;
      timetableSourceCalendar=null;
      timetableSourceExtra='';
    }
    await student('access/appoint-leader',{orgId,userId:studentId,directionId},403);
    await student('access/appoint-moderator',{orgId,userId:studentId},403);
    await student('access/invite',{orgId,role:'external'},403);
    await owner('access/appoint-leader',{orgId,userId:studentId,directionId});
    check((await context()).role==='leader','Leader role missing');
    const otherDirection=randomUUID(),otherProject=randomUUID();
    sql("insert into brief.directions(id,org_id,name) values ('"+otherDirection+"','"+orgId+"','QA Other Direction');",'other direction fixture');
    await owner('work/create-project',{orgId,directionId:otherDirection,projectId:otherProject,title:'QA Other Project'});
    check((await student('work/candidates',{orgId,projectId})).result.some(x=>x.user_id===ownerId),'Cross-direction candidate missing');
    await student('work/candidates',{orgId,projectId:otherProject},403);
    check(!(await student('work/managed-projects',{orgId})).result.some(x=>x.id===otherProject),'Foreign managed project');
    await student('work/create-task',{orgId,projectId:otherProject,taskId:randomUUID(),title:'Forbidden',assignees:[studentId]},403);
    console.log('PASS leader scoped assignment and managed projects');
    await owner('access/restrict',{orgId,userId:studentId,state:'suspended'});
    check((await context()).state==='suspended','Suspension missing');
    await student('access/invite',{orgId,role:'student'},403);
    await student('work/tasks',{orgId},403);
    await student('work/events',range,403);
    await student('work/signup-event',{orgId,eventId:signupId},403);
    await student('work/withdraw-event',{orgId,eventId:signupId},403);
    await student('work/event-participants',{orgId,eventId:signupId},403);
    await student('work/announcements',{orgId},403);
    await student('work/get-timezone',{orgId},403);
    await student('work/event-reminders',{orgId},403);
    await student('work/set-reminder-preference',{orgId,minutes:0},403);
    await student('work/timetable',{orgId,start:'2026-12-13T17:00:00Z',end:'2026-12-20T17:00:00Z'},403);
    await student('work/set-timezone',{orgId,zone:'UTC'},403);
    await student('work/acknowledge-announcement',{orgId,announcementId},403);
    await student('work/history',{orgId,taskId},403);
    await student('work/results',{orgId,taskId},403);
    await student('work/candidates',{orgId,projectId},403);
    // Separate synthetic DB fixture for moderator path after leader restriction.
    sql("update brief.members set state='active' where org_id='"+orgId+"' and user_id='"+studentId+"';",'restore synthetic fixture');
    await owner('access/appoint-moderator',{orgId,userId:studentId});
    check((await context()).role==='moderator','Moderator role missing');
    check((await student('access/members',{orgId,pageSize:1})).result.length===1,'Moderator page missing');
    await student('access/restrict',{orgId,userId:studentId,state:'graduated'},403);
    console.log('PASS role transitions, scope, forbidden self-promotion and moderator pagination');
  }
  await student('auth/refresh', {});
  check((await student('auth/session')).id === studentId, 'Refresh changed the identity');
  await owner('access/restrict', {orgId, userId: studentId, state: 'graduated'});
  check((await context()).state === 'graduated', 'Graduated expected');
  await ui.student.reload('Выпускник');
  await ui.student.logout(false);
  const next = password();
  const code = await ui.student.reset(studentLogin.email, next, async () => {
    const message = await receiveMessage();
    const code = message.match(/BRIEF-OTP-(\d{6,10})/)?.[1];
    check(code, 'No recovery code in local SMTP');
    return code;
  });
  await student('auth/reset', {email: studentLogin.email, password: password(), code}, 400);
  await student('auth/refresh', {}, 401);
  await student('auth/login', studentLogin, 401);
  await student('auth/login', {email: studentLogin.email, password: next});
  await ui.student.login({email: studentLogin.email, password: next});
  await ui.student.logout();
  console.log('PASS password reset in Chrome, old password, old refresh and OTP reuse denied');
  await ui.owner.logout();
  console.log('PASS isolated Chrome profiles at 390 and 1440, form, approval, status reload and logout');
  await student('access/invite', {orgId, role: 'student'}, 403);
  console.log('PASS actual PostgREST identity, invitation, pending, manual approval, refresh and graduation');
  for (const call of [owner, student]) {
    check((await call('auth/logout', {})).providerRevocationConfirmed, 'Provider did not confirm logout');
    await call('auth/session', undefined, 401);
  }
  console.log('PASS logout acknowledged by Auth and both session cookie jars cleared');
}

async function run() {
  check(/^\d+$/.test(pgPort) && dbEnv.PGPASSWORD?.length === 64, 'Expected a private test cluster');
  check(sql("select current_database() = 'brief_identity_qa' and current_user = 'brief_ci' and " +
    "current_setting('server_version_num')::int/10000 = 17 and to_regnamespace('auth') is null " +
    "and to_regnamespace('brief') is null and to_regrole('authenticated') is null;", 'preflight') === 't',
    'Only an empty PostgreSQL 17 test cluster is supported');
  // Auth migration 20240612123726 grants read access to a role named postgres.
  // This cluster's bootstrap user is brief_ci, so create the grantee without login.
  sql("create role postgres nologin; create role authenticated nologin; " +
      "create role auth_qa login password '" + authPassword + "'; " +
      "create schema auth authorization auth_qa; " +
      "alter role auth_qa set search_path = auth, public; " +
      "create role rest_qa login noinherit password '" + restPassword + "'; " +
      "grant authenticated to rest_qa;", 'isolated roles');

  const smtp = await listen(createServer(receiveMail));
  const templatePort = await listen(httpServer((req, res) => {
    if (req.url !== '/recovery.html') return res.writeHead(404).end();
    res.writeHead(200, {'Content-Type': 'text/html'});
    res.end('<p>BRIEF-OTP-{{ .Token }}</p>');
  }));
  const authPort = await availablePort(), restPort = await availablePort();
  const provider = 'https://' + host + ':' + await listen(gateway(authPort, restPort));
  let handler;
  let rustPort = null;
  const api = createApiServer(req => handler(req), listener => httpsServer(tls, localUI((req,res) => {
    if (!process.env.BRIEF_RUST_AUTH_BIN) return listener(req,res);
    if (!rustPort) return res.writeHead(503).end();
    const upstream = request({host,port:rustPort,path:req.url,method:req.method,headers:req.headers,timeout:30000}, reply => {
      res.writeHead(reply.statusCode,reply.headers);
      reply.pipe(res);
    });
    upstream.on('timeout',()=>upstream.destroy());
    upstream.on('error',()=>{if(!res.headersSent)res.writeHead(502).end();else res.destroy()});
    req.pipe(upstream);
  }, orgId)));
  const origin = 'https://' + host + ':' + await listen(api);
  // No production env switch. Test-only server, loopback and local SMTP only.
  await start('auth', {
    GOTRUE_API_HOST: host, PORT: String(authPort), API_EXTERNAL_URL: provider,
    GOTRUE_SITE_URL: origin, GOTRUE_DB_DRIVER: 'postgres', DB_NAMESPACE: 'auth',
    DATABASE_URL: databaseUrl('auth_qa', authPassword),
    GOTRUE_JWT_SECRET: signingKey, GOTRUE_JWT_AUD: 'authenticated',
    GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated', GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true',
    GOTRUE_DISABLE_SIGNUP: 'false', GOTRUE_MAILER_AUTOCONFIRM: 'false',
    GOTRUE_MAILER_URLPATHS_CONFIRMATION: '/auth/v1/verify',
    GOTRUE_MAILER_TEMPLATES_RECOVERY: 'http://' + host + ':' + templatePort + '/recovery.html',
    GOTRUE_SMTP_HOST: host, GOTRUE_SMTP_PORT: String(smtp),
    GOTRUE_SMTP_ADMIN_EMAIL: 'auth@example.invalid', GOTRUE_SMTP_SENDER_NAME: 'QA',
  }, authPort, '/health');
  sql('grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;',
    'provider identity grants');
  for (const file of ['001_foundation', '002_access_control', '003_registration_management',
    '004_projects_tasks', '005_verified_access', '006_task_audit_reason', '007_task_history_candidates', '008_project_details', '009_task_filters', '010_task_submissions', '011_calendar_deadlines', '012_calendar_events', '013_event_signups', '014_announcements', '015_event_lifecycle', '016_event_participants', '017_announcement_recipients', '018_event_templates', '019_user_timezone', '020_group_timetable', '021_work_ui_context', '022_work_create_replay', '023_candidate_search', '024_event_reminders', '025_calendar_publication_replay', '026_calendar_detail', '027_calendar_export', '028_versioned_event_signup', '029_reviewed_timetable_revision', '030_timetable_preview_diff', '031_safe_timetable_refresh', '032_event_delivery', '033_timetable_provenance']) {
    sql(readFileSync('db/' + file + '.sql', 'utf8'), file);
  }
  await start('postgrest', {
    PGRST_DB_URI: databaseUrl('rest_qa', restPassword), PGRST_DB_SCHEMAS: 'brief',
    PGRST_JWT_SECRET: signingKey, PGRST_JWT_AUD: 'authenticated',
    PGRST_SERVER_HOST: host, PGRST_SERVER_PORT: String(restPort),
  }, restPort, '/');
  if (!process.env.BRIEF_RUST_AUTH_BIN) handler = createAccessHandler({supabaseUrl: provider, publicKey: 'local-gateway', origin, organizationId: orgId});
  if (process.env.BRIEF_RUST_AUTH_BIN) {
    copyFileSync(process.env.BRIEF_RUST_AUTH_BIN,join(dir,'brief-auth'));
    chmodSync(join(dir,'brief-auth'),0o700);
    rustPort = await availablePort();
    await start('brief-auth', {
      PORT:String(rustPort), BRIEF_AUTH_MODE:'integration', BRIEF_SYNTHETIC_ONLY:'true',
      BRIEF_AUTH_URL:provider, BRIEF_ORIGIN:origin, BRIEF_ORG_ID:orgId,
      BRIEF_AUTH_CA_FILE:join(dir,'ca.pem'), BRIEF_AUTH_PUBLIC_KEY:'local-gateway',
      BRIEF_TIMETABLE_SOURCE:'synthetic',
    },rustPort,'/api/config');
    const base = 'http://127.0.0.1:'+rustPort;
    const cfg = await (await fetch(base+'/api/config')).json();
    check(cfg.authEngine==='rust-http-v1' && cfg.environment==='synthetic-loopback','Rust service not selected');
    const post = (path,body,headers) => fetch(base+path,{method:'POST',headers,body});
    const headers={origin,'content-type':'application/json'};
    check((await post('/api/auth/login','{}',{...headers,origin:'https://evil.invalid'})).status===403,'Rust cross origin');
    check((await post('/api/auth/login','{}',{origin,'content-type':'text/plain'})).status===403,'Rust media type');
    check((await post('/api/auth/login','x'.repeat(16385),headers)).status===413,'Rust body bound');
    check((await post('/api/auth/login','{',headers)).status===400,'Rust malformed JSON');
    check((await post('/api/auth/refresh','{}',headers)).status===401,'Rust missing refresh');
    check((await post('/api/auth/unknown','{}',headers)).status===404,'Rust unknown route');
    check((await fetch(base+'/api/auth/session')).status===401,'Rust missing session');
    check((await post('/api/access/context',JSON.stringify({orgId}),headers)).status===401,'Rust missing access session');
    console.log('PASS Rust HTTP adapter selected, cross-origin, media, bounded body, unknown route and no session denied');
  }
  await exercise(origin, provider);
}

try {
  await run();
} catch (error) {
  // Avoid disclosing raw network exceptions, e.g. confirmation URLs.
  const safe = error.stack?.includes('at check (') && !error.message.includes('://');
  console.error(safe ? error.message : 'Integration failed at ' +
    (error.stack?.match(/identity-flow\.mjs:\d+/)?.[0] ?? 'startup'));
  process.exitCode = 1;
} finally {
  for (const child of running) child.kill();
  for (const server of listeners) {
    server.closeAllConnections?.();
    if (server.listening) server.close();
  }
}
