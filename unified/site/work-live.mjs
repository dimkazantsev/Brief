// A dedicated synthetic-only connected view. No demo records or localStorage.
// Uses the approved Atlas UI components; actual roles and transitions are server-owned.
const $=s=>document.querySelector(s), root=$('#work'), modal=$('#modal');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const states={assigned:'Назначена',in_progress:'В работе',review:'На проверке',done:'Выполнена',declined:'Отказ',cancelled:'Отменена'};
const label=s=>states[s]||'Неизвестный статус';
const badge=s=>'<span class="pill" data-status="'+esc(label(s))+'">'+esc(label(s))+'</span>';
let orgId,context,route='projects',rows=[],cursor=null,busy=false,selected=null,projects=[],members=[];
const notice=(text)=>{$('#notice').textContent=text;$('#notice').hidden=false};
async function request(path,body){
 const response=await fetch('/api/'+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
 if(!response.ok){const e=new Error('HTTP '+response.status);e.status=response.status;throw e}
 return response.json();
}
const call=async(path,body={})=>(await request(path,{...body,orgId})).result;
const active=()=>context?.state==='active'&&context.role!=='external';
const manager=()=>['owner','moderator','leader'].includes(context?.role);
const nameDir=id=>context.directions?.find(d=>d.id===id)?.name||'Направление';
const niceDate=v=>v?new Date(v).toLocaleString('ru-RU'):'Без срока';
function fail(e){
 if(e.status===401||e.status===403){
   rows=[];projects=[];members=[];selected=null;context=null;modal.close();
   root.innerHTML='<p class="empty">Сессия или доступ недействительны. <a href="/registration.html">Войти</a></p>';
   $('#connection').textContent='Доступ ограничен';
 }else notice(e.status===409?'Поручение изменено другим участником. Обновите данные перед новым действием.':'Операция не подтверждена сервером. Обновите данные перед повтором.');
}
function showDialog(title,body){
 modal.innerHTML='<div class="modal-head"><h2 id="modal-title">'+esc(title)+'</h2><button class="ghost" type="button" data-action="close">Закрыть</button></div><div class="modal-body">'+body+'</div>';
 if(!modal.open)modal.showModal();
}
function render(){
 root.setAttribute('aria-busy','false');
 for(const b of document.querySelectorAll('[data-route]')){b.classList.toggle('active',b.dataset.route===route);if(b.dataset.route===route)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')}
 const title=route==='projects'?'Проекты':'Поручения';
 const add=manager()?'<button class="btn" data-action="create">'+(route==='projects'?'Новый проект':'Новое поручение')+'</button>':'';
 const list=rows.length?rows.map(row=>route==='projects'
 ?'<article class="panel panel-pad"><div class="eyebrow">'+esc(nameDir(row.direction_id))+'</div><h2>'+esc(row.title)+'</h2><p class="muted">'+(row.can_manage?'Доступно управление':'Доступно чтение')+'</p><button class="text-btn" data-action="project" data-id="'+esc(row.id)+'">Поручения проекта</button></article>'
 :'<div class="row"><button class="task-open" style="min-width:0;overflow-wrap:anywhere;white-space:normal;text-align:left" data-action="detail" data-id="'+esc(row.id)+'">'+esc(row.title)+'</button><span class="row-main small">'+esc(niceDate(row.due_at))+'</span>'+badge(row.state)+'</div>').join('')
 :'<p class="empty">Нет записей на этой странице.</p>';
 root.innerHTML='<div class="page-head"><div><div class="eyebrow">РАБОЧЕЕ ПРОСТРАНСТВО</div><h1>'+title+'</h1><p>Данные PostgreSQL через Rust API</p></div>'+add+'</div><div class="sectionbar"><button class="ghost" data-action="reload">Обновить</button>'+ (selected?'<button class="ghost" data-action="all">Все проекты</button>':'')+'</div><section class="'+(route==='projects'?'atlas-grid':'panel')+'">'+list+'</section><div class="actions">'+(cursor?'<button class="ghost" data-action="first">Первая страница</button>':'')+(rows.length===(route==='projects'?40:10)?'<button class="ghost" data-action="next">Следующая страница</button>':'')+'</div>';
}
async function load(){
 if(!active())return;
 const args={after:cursor};
 if(route==='tasks')args.projectId=selected;
 rows=await call('work/'+route,args);
 if(!Array.isArray(rows))throw Error('Invalid page');
 render();
}
function detail(row){
 const own=row.performers.find(p=>p.id===context.userId);
 const open=!['done','declined','cancelled'].includes(row.state);
 const actions=[];
 if(open&&own?.state==='assigned')actions.push(['accept','Принять']);
 if(open&&own?.state==='in_progress')actions.push(['submit','На проверку']);
 if(open&&['assigned','in_progress'].includes(own?.state))actions.push(['decline','Отказаться']);
 if(row.can_review&&row.state==='review')actions.push(['approve','Одобрить'],['return','Вернуть']);
 showDialog(row.title,badge(row.state)+'<p class="detail-text">'+esc(row.description)+'</p><p class="small">'+esc(niceDate(row.due_at))+'</p><h3>Исполнители</h3>'+row.performers.map(p=>'<div class="performer-row"><strong>'+esc(p.name)+'</strong>'+badge(p.state)+(p.reason?'<small>'+esc(p.reason)+'</small>':'')+'</div>').join('')+'<div class="actions">'+actions.map(([a,t])=>'<button class="btn" data-action="transition" data-id="'+esc(row.id)+'" data-transition="'+a+'">'+t+'</button>').join('')+'</div>');
}
async function create(){
 if(!manager())return;
 if(route==='projects'){
  showDialog('Новый проект','<form class="form" id="create-project"><label>Название<input class="input-full" required minlength="2" maxlength="150" name="title"></label><label>Направление<select class="field" required name="direction">'+(context.directions||[]).map(d=>'<option value="'+esc(d.id)+'">'+esc(d.name)+'</option>').join('')+'</select></label><button class="btn" type="submit">Создать проект</button></form>');
 }else{
  projects=(await call('work/projects',{pageSize:100})).filter(p=>p.can_manage);
  // The existing directory RPC is moderator-only. Leaders cannot yet pick
  // assignees through this form; never bypass its permission check.
  if(context.role==='leader'){notice('Выбор исполнителей для руководителя направления требует отдельного API.');return}
  members=(await call('access/members',{state:'active',pageSize:100})).filter(m=>m.role!=='external');
  if(!projects.length||!members.length){notice('Нет доступных проектов или исполнителей.');return}
  showDialog('Новое поручение','<form class="form" id="create-task"><label>Название<input class="input-full" required minlength="2" maxlength="150" name="title"></label><label>Проект<select class="field" required name="project">'+projects.map(p=>'<option value="'+esc(p.id)+'" '+(p.id===selected?'selected':'')+'>'+esc(p.title)+'</option>').join('')+'</select></label><label>Описание<textarea name="description" maxlength="8000"></textarea></label><label>Срок<input class="input-full" name="due" type="datetime-local"></label><fieldset><legend>Равноправные исполнители</legend>'+members.map((p,i)=>'<label><input type="checkbox" name="assignees" value="'+esc(p.user_id)+'" '+(i===0?'checked':'')+'>'+esc(p.display_name)+'</label>').join('')+'</fieldset><button class="btn" type="submit">Назначить</button></form>');
 }
}
async function mutate(taskId,action,reason){
 const row=rows.find(r=>r.id===taskId);if(!row)return;
 try{await call('work/task-action',{taskId,action,version:row.version,reason});}
 catch(e){if(e.status===409){modal.close();await load();notice('Поручение изменено другим участником. Данные обновлены. Повторите действие вручную.');return}throw e}
 await load();const updated=rows.find(r=>r.id===taskId);if(updated)detail(updated);else modal.close();
 notice('Изменение подтверждено сервером');
}
async function exclusive(fn){
 if(busy||!active())return;
 busy=true;
 const controls=[...document.querySelectorAll('button')].filter(b=>!b.disabled);
 for(const b of controls)b.disabled=true;
 try{await fn()}catch(e){fail(e)}finally{busy=false;for(const b of controls)if(b.isConnected)b.disabled=false}
}
document.addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b)return;
 const a=b.dataset.action;
 if(a==='close'){modal.close();return}
 if(!a&&!b.dataset.route)return;
 void exclusive(async()=>{
  if(b.dataset.route){route=b.dataset.route;selected=null;cursor=null;modal.close();await load();return}
  if(a==='reload'){await load();return}
  if(a==='first'||a==='all'||a==='next'){if(a==='all')selected=null;cursor=a==='next'?rows.at(-1)?.id:null;await load();return}
  if(a==='project'){route='tasks';selected=b.dataset.id;cursor=null;await load();return}
  if(a==='detail'){const row=rows.find(r=>r.id===b.dataset.id);if(row)detail(row);return}
  if(a==='create'){await create();return}
  if(a==='transition'){
    const act=b.dataset.transition,id=b.dataset.id;
    if(['return','decline'].includes(act)){
      showDialog(act==='return'?'Причина возврата':'Причина отказа','<form class="form" id="reason" data-id="'+esc(id)+'" data-transition="'+esc(act)+'"><label>Причина<textarea name="reason" required maxlength="1000"></textarea></label><button class="btn" type="submit">Подтвердить</button></form>');
    }else await mutate(id,act,null);
  }
 });
});
document.addEventListener('submit',e=>{
 const f=e.target;if(!['create-project','create-task','reason'].includes(f.id))return;e.preventDefault();
 const data=new FormData(f),get=k=>String(data.get(k)||'').trim();
 void exclusive(async()=>{
  if(f.id==='reason'){await mutate(f.dataset.id,f.dataset.transition,get('reason'));return}
  if(f.id==='create-project'){
    await call('work/create-project',{projectId:crypto.randomUUID(),directionId:get('direction'),title:get('title')});route='projects';
  }else{
    const assignees=data.getAll('assignees');if(!assignees.length){notice('Выберите исполнителей');return}
    const due=get('due')?new Date(get('due')).toISOString().replace('.000Z','Z'):null;
    await call('work/create-task',{taskId:crypto.randomUUID(),projectId:get('project'),title:get('title'),description:get('description'),assignees,due});route='tasks';selected=get('project');
  }
  modal.close();cursor=null;await load();notice('Создание подтверждено сервером');
 });
});
try {
 const config=await request('config');
 // This build has no production mode. No query parameter enables it.
 if(location.hostname!=='127.0.0.1'||location.protocol!=='https:'||config.environment!=='synthetic-loopback'||config.registrationEnabled!==true)throw Error('Not a synthetic integration environment');
 orgId=config.organizationId;
 const session=await request('auth/session');
 context=await call('access/context');
 if(session.id!==context.userId||!active())throw Object.assign(Error('Access denied'),{status:403});
 await load();$('#connection').textContent='Сервер подключен';
} catch(e){root.setAttribute('aria-busy','false');root.innerHTML='<p class="empty">Подключение недоступно. <a href="/registration.html">Войти</a></p>';$('#connection').textContent='Сервер недоступен';}
