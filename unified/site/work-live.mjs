// A dedicated synthetic-only connected view. No demo records or localStorage.
// Uses the approved Atlas UI components; actual roles and transitions are server-owned.
import { I, navs, brand, navigationButton } from './shell.mjs';
import {calendarWeek,civilDate,wallDate,localValue,validZone} from './calendar-zone.mjs';
const $=s=>document.querySelector(s);
const workspace=$('#root');
const available=new Set(['home','projects','tasks','calendar','announcements']);
let neonCalendarOnly=false;
const navigation=()=>navs.map(([label,r,icon])=>navigationButton(label,r,icon,'home',!available.has(r))).join('');
workspace.innerHTML=`<header class="top"><div class="top-inner"><button class="logo" data-route="home" aria-label="БРИФ, главная">${brand}</button><nav class="nav" aria-label="Основные разделы">${navigation()}</nav><div class="tools"><a class="ghost" href="/registration.html">${I('user')}<span>Аккаунт</span></a></div></div></header><main class="wrap"><div class="crumb"><span>БРИФ / Рабочее пространство</span><span class="right" id="connection" role="status">Подключение</span></div><div id="work" aria-busy="true"><p>Проверяем сессию…</p></div><footer class="footer"><span>БРИФ · Университетское пространство</span><span>Изолированный синтетический стенд</span></footer></main><nav class="mobile-nav" aria-label="Мобильные разделы">${navigation()}</nav>`;
const root=$('#work'), modal=$('#modal');
workspace.classList.add('connected-work');
document.documentElement.classList.add('connected-work-page');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const states={assigned:'Назначена',in_progress:'В работе',review:'На проверке',done:'Выполнена',declined:'Отказ',cancelled:'Отменена'};
const label=s=>states[s]||'Неизвестный статус';
const badge=s=>'<span class="pill" data-status="'+esc(label(s))+'">'+esc(label(s))+'</span>';
let orgId,context,route='home',rows=[],cursor=null,busy=false,selected=null,projects=[],members=[];
let historyRows=[], historyTask=null, projectAfter=null, memberAfter=null, chosen=new Set(), chosenNames=new Map(), candidateQuery='';
let modalOrigin=null, pendingFocus=null;
let taskFilter=null, mineOnly=false, taskView='list', directionFilter=null, reviewOnly=false, selectedProject=null, dialogTask=null;
let resultRows=[],resultTask=null;
let weekOffset=0,dayIndex=0,eventRows=[],eventCursor=null,announcementRows=[];
let reminderPage=null;
let lessonRows=[],lessonCursor=null;
let recipientAfter=null,recipientChoices=new Map();
let templateRows=[],templateAfter=null;
const canPublishEvent=()=>['owner','moderator'].includes(context?.role);
const notice=(text)=>{$('#notice').textContent=text;$('#notice').hidden=false};
const clearNotice=()=>{$('#notice').hidden=true;$('#notice').textContent=''};
async function request(path,body){
 const response=await fetch('/api/'+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
 if(!response.ok){const e=new Error('HTTP '+response.status);e.status=response.status;try{e.code=(await response.json()).error}catch{}throw e}
 return response.json();
}
const call=async(path,body={})=>(await request(path,{...body,orgId})).result;
const active=()=>context?.state==='active'&&context.role!=='external';
const manager=()=>['owner','moderator','leader'].includes(context?.role);
const nameDir=id=>context.directions?.find(d=>d.id===id)?.name||'Направление';
const deviceZone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC';
let preferredZone=null;
const selectedZone=()=>preferredZone&&validZone(preferredZone)?preferredZone:deviceZone;
const niceDate=v=>v?new Date(v).toLocaleString('ru-RU',{timeZone:selectedZone()}):'Без срока';
const todayIndex=()=> (civilDate(new Date(),selectedZone()).getUTCDay()+6)%7;
const inputDate=v=>wallDate(v,selectedZone());

function fail(e){
 if(e.status===401||e.status===403){
   rows=[];eventRows=[];lessonRows=[];eventCursor=null;lessonCursor=null;announcementRows=[];reminderPage=null;recipientAfter=null;recipientChoices.clear();templateRows=[];templateAfter=null;projects=[];members=[];historyRows=[];resultRows=[];resultTask=null;chosen.clear();chosenNames.clear();candidateQuery='';modalOrigin=null;pendingFocus=null;selected=null;selectedProject=null;dialogTask=null;context=null;preferredZone=null;modal.close();modal.replaceChildren();
   if(neonCalendarOnly)showNeonLogin('Сессия или доступ недействительны.');
   else root.innerHTML='<p class="empty">Сессия или доступ недействительны. <a href="/registration.html">Войти</a></p>';
   $('#connection').textContent='Доступ ограничен';
 }else if(e.code==='creation_conflict')notice('Этот идентификатор уже использован. Проверьте существующую запись перед созданием новой.');
 else notice(e.status===409?(route==='calendar'?(e.code==='event_full'?'Места закончились. Обновите календарь.':'Событие изменилось. Закройте карточку и обновите календарь.'):'Поручение изменено другим участником. Обновите данные перед новым действием.'):'Операция не подтверждена сервером. Обновите данные перед повтором.');
}
function showDialog(title,body){
 if(!modal.open)modalOrigin=pendingFocus;
 modal.innerHTML='<div class="modal-head"><h2 id="modal-title" style="min-width:0;overflow-wrap:anywhere">'+esc(title)+'</h2><button class="ghost" type="button" data-action="close">Закрыть</button></div><div class="modal-body">'+body+'</div>';
 if(!modal.open)modal.showModal();
 const heading=modal.querySelector('#modal-title');heading.tabIndex=-1;heading.focus({preventScroll:true});
}
function projectCard(row){
 const pc=Number.isInteger(row.progress)&&row.progress>=0&&row.progress<=100?row.progress:0;
 return '<button class="panel project-card" data-action="project" data-id="'+esc(row.id)+'"><div class="project-head"><span class="project-symbol">'+I('project')+'</span><div><h3>'+esc(row.title)+'</h3><small>'+esc(nameDir(row.direction_id))+'</small></div>'+I('chev')+'</div><p class="small">'+esc(row.description||'Описание не указано')+'</p><div class="progress-line"><div class="progress" role="progressbar" aria-label="Выполнение доступных поручений" aria-valuenow="'+pc+'" aria-valuemin="0" aria-valuemax="100"><i style="width:'+pc+'%"></i></div><b>'+pc+'%</b></div><div class="project-foot"><span class="small">'+esc(row.visible_done)+' из '+esc(row.visible_tasks)+' доступных поручений</span><span class="small">'+esc(niceDate(row.due_at))+'</span></div></button>';
}
const findTask=id=>dialogTask?.id===id?dialogTask:rows.find(r=>r.id===id);
const directionControls=()=>'<div class="chip-row" aria-label="Направления проектов">'+[{id:'',name:'Все направления'},...(context.directions||[])].map(d=>'<button class="chip '+((directionFilter||'')===d.id?'active':'')+'" data-action="direction-filter" data-id="'+esc(d.id)+'" aria-pressed="'+((directionFilter||'')===d.id)+'">'+esc(d.name)+'</button>').join('')+'</div>';
const taskControls=()=>'<div class="sectionbar"><div class="chip-row" aria-label="Статусы поручений">'+[['','Все'],...Object.entries(states)].map(([s,t])=>'<button class="chip '+((taskFilter||'')===s?'active':'')+'" data-action="filter" data-filter="'+s+'" aria-pressed="'+((taskFilter||'')===s)+'">'+t+'</button>').join('')+'</div><div class="chip-row" aria-label="Вид поручений"><button class="chip '+(mineOnly?'active':'')+'" data-action="mine" aria-pressed="'+mineOnly+'">Мои поручения</button>'+(manager()?'<button class="chip '+(reviewOnly?'active':'')+'" data-action="review-queue" aria-pressed="'+reviewOnly+'">На согласование</button>':'')+[['list','Список','list'],['board','Доска','grid']].map(([v,t,i])=>'<button class="chip '+(taskView===v?'active':'')+'" data-action="view" data-view="'+v+'" aria-pressed="'+(taskView===v)+'">'+I(i)+' '+t+'</button>').join('')+'</div></div>';
function board(){
 const keys=taskFilter?[taskFilter]:Object.keys(states);
 const column=s=>{const cards=rows.filter(r=>r.state===s);return '<section class="kanban-col" data-column="'+s+'"><h3>'+esc(label(s))+'<span class="count" aria-label="На странице">'+cards.length+'</span></h3>'+ (cards.map(r=>'<button class="kanban-card" data-action="detail" data-id="'+esc(r.id)+'"><strong style="overflow-wrap:anywhere">'+esc(r.title)+'</strong><span class="foot"><small>'+esc(niceDate(r.due_at))+'</small><small>'+r.performers.length+' исполн.</small></span></button>').join('')||'<p class="board-note">Нет задач</p>')+'</section>'};
 const main=keys.filter(s=>!['declined','cancelled'].includes(s));
 const rest=keys.filter(s=>['declined','cancelled'].includes(s)&&(taskFilter||rows.some(r=>r.state===s)));
 return '<p class="small muted">Доска текущей страницы. Числа показывают только загруженные поручения.</p>'+(main.length?'<div class="kanban">'+main.map(column).join('')+'</div>':'')+(rest.length?'<div class="kanban">'+rest.map(column).join('')+'</div>':'');
}
function weekBounds(){return calendarWeek(new Date(),selectedZone(),weekOffset)}
const utc=d=>d.toISOString().replace('.000Z','Z');
const dayKey=d=>d.toISOString().slice(0,10);
const timeOf=v=>new Date(v).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:selectedZone()});
function timezoneDialog(){
 const zones=[...new Set(['UTC',deviceZone,'Asia/Barnaul',...(Intl.supportedValuesOf?.('timeZone')||[])])];
 showDialog('Часовой пояс','<form class="form" id="set-timezone"><p class="small">Пустое поле означает автоматический пояс устройства. Время событий хранится без изменений.</p><label>Часовой пояс<input class="input-full" name="zone" list="timezone-options" maxlength="100" value="'+esc(preferredZone||'')+'" placeholder="'+esc(deviceZone)+'"></label><datalist id="timezone-options">'+zones.map(z=>'<option value="'+esc(z)+'"></option>').join('')+'</datalist><button class="btn" type="submit">Сохранить</button></form>');
}
function renderCalendar(){
 const {days}=weekBounds();
 const items=[...rows.map(r=>({...r,at:r.due_at,itemType:'task'})),...eventRows.map(r=>({...r,at:r.starts_at,itemType:'event'})),...lessonRows.map(r=>({...r,at:r.starts_at,itemType:'lesson'}))];
 const grouped=days.map(d=>items.filter(r=>dayKey(civilDate(r.at,selectedZone()))===dayKey(d)).sort((a,b)=>Date.parse(a.at)-Date.parse(b.at)));
 const kindText=r=>r.itemType==='task'?label(r.state):r.itemType==='lesson'?'Занятие':r.cancelled_at?'Отменено':r.kind==='consultation'?'Консультация':'Мероприятие';
 const itemAction=r=>r.itemType==='task'?'detail':r.itemType==='lesson'?'lesson-detail':'event-detail';
 const names=['Пн','Вт','Ср','Чт','Пт','Сб','Вс'];
 const card=r=>'<button class="cal-card '+(r.itemType==='task'?'deadline':'')+'" data-action="'+itemAction(r)+'" data-id="'+esc(r.id)+'"><small>'+esc(timeOf(r.at))+'</small><strong style="overflow-wrap:anywhere">'+esc(r.title)+'</strong><small>'+esc(kindText(r))+'</small></button>';
 const agenda=i=>'<div class="timeline">'+(grouped[i].map(r=>'<button class="event" data-action="'+itemAction(r)+'" data-id="'+esc(r.id)+'"><time>'+esc(timeOf(r.at))+'</time><span class="pin"></span><span><strong style="overflow-wrap:anywhere">'+esc(r.title)+'</strong><small>'+esc(r.itemType==='task'?'Срок поручения':kindText(r))+'</small></span></button>').join('')||'<p class="empty">Нет дел на этой странице.</p>')+'</div>';
 const range=days[0].toLocaleDateString('ru-RU',{day:'numeric',month:'short',timeZone:'UTC'})+' — '+days[6].toLocaleDateString('ru-RU',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
 const zone=selectedZone();
 root.innerHTML=`<div class="page-head rhythm-head"><div><div class="eyebrow">ВРЕМЯ / ПЛАНИРОВАНИЕ</div><h1>Календарь</h1><p>Личные сроки и общие события. Часовой пояс: ${esc(zone)}.</p></div><div class="actions"><button class="ghost" data-action="event-reminders">Напоминания</button><button class="ghost" data-action="timezone">Часовой пояс</button><button class="ghost" data-action="reload">Обновить</button>${canPublishEvent()?'<button class="ghost" data-action="import-timetable">Импорт расписания</button><button class="ghost" data-action="event-templates">Шаблоны</button><button class="btn" data-action="create-event">Новое событие</button>':''}</div></div>
 <div class="calendar-layout"><section class="panel"><div class="week-toolbar"><h2>${esc(range)}</h2><div class="controls"><button class="square" data-action="week" data-offset="-1" aria-label="Предыдущая неделя">${I('left')}</button><button class="ghost" data-action="today">Сегодня</button><button class="square" data-action="week" data-offset="1" aria-label="Следующая неделя">${I('chev')}</button></div></div>
 <div class="week-grid">${days.map((d,i)=>'<div class="day-col '+(dayIndex===i?'active':'')+'"><button class="day-select" data-action="day" data-day="'+i+'" aria-pressed="'+(dayIndex===i)+'"><span>'+names[i]+'</span><strong>'+d.getUTCDate()+'</strong></button>'+ (grouped[i].map(card).join('')||'<div class="day-empty">Нет дел</div>')+'</div>').join('')}</div>
 <div class="week-mobile"><div class="mobile-days">${days.map((d,i)=>'<button class="'+(dayIndex===i?'active':'')+'" data-action="day" data-day="'+i+'" aria-pressed="'+(dayIndex===i)+'"><span>'+names[i]+'</span><strong>'+d.getUTCDate()+'</strong><span>'+grouped[i].length+'</span></button>').join('')}</div>${agenda(dayIndex)}</div>
 <div class="week-legend"><span><i class="dot"></i> События</span><span><i class="dot" style="background:#6754cc"></i> Сроки поручений</span></div></section><aside class="calendar-aside vstack"><div class="panel day-card"><div class="eyebrow">ВЫБРАННЫЙ ДЕНЬ</div><strong class="num">${days[dayIndex].getUTCDate()}</strong><h2>${esc(days[dayIndex].toLocaleDateString('ru-RU',{weekday:'long',month:'long',timeZone:'UTC'}))}</h2><p class="muted">${grouped[dayIndex].length} дел на странице</p></div><section class="panel panel-pad"><h2>Повестка дня</h2>${agenda(dayIndex)}</section></aside></div>
 <p class="small muted">Сроки, события и занятия загружаются отдельными страницами. Занятия показаны по группе профиля. Источник расписания: <a href="https://www.asu.ru/timetable/students/" target="_blank" rel="noopener noreferrer">АлтГУ</a>. Обновление пока выполняется модератором.</p><div class="actions">${cursor?'<button class="ghost" data-action="first">Первые сроки</button>':''}${rows.length===10?'<button class="ghost" data-action="next">Еще сроки</button>':''}${eventCursor?'<button class="ghost" data-action="event-first">Первые события</button>':''}${eventRows.length===20?'<button class="ghost" data-action="event-next">Еще события</button>':''}${lessonCursor?'<button class="ghost" data-action="lesson-first">Первые занятия</button>':''}${lessonRows.length===20?'<button class="ghost" data-action="lesson-next">Еще занятия</button>':''}</div>`;
}
function markRoute(){
 for(const b of document.querySelectorAll('nav [data-route]')){b.classList.toggle('active',b.dataset.route===route);if(b.dataset.route===route)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')}
}
function render(){
 root.setAttribute('aria-busy',String(busy));markRoute();
 if(route==='home'){
  renderHome();return;
 }
 if(route==='calendar'){renderCalendar();return}
 if(route==='announcements'){renderAnnouncements();return}
 const title=route==='projects'?'Проекты':'Поручения';
 const add=(manager()&&(route==='projects'||!selected||selectedProject?.can_manage))?'<button class="btn" data-action="create">'+(route==='projects'?'Новый проект':'Новое поручение')+'</button>':'';
 const list=rows.length?rows.map(row=>route==='projects'
 ?projectCard(row)
 :'<div class="row work-task-row"><button class="task-open" data-action="detail" data-id="'+esc(row.id)+'">'+esc(row.title)+'</button><span class="work-task-due small">'+esc(niceDate(row.due_at))+'</span>'+badge(row.state)+'</div>').join('')
 :'<p class="empty">Нет записей на этой странице.</p>';
 root.innerHTML='<div class="page-head"><div><div class="eyebrow">РАБОЧЕЕ ПРОСТРАНСТВО</div><h1>'+title+'</h1><p>'+esc(route==='tasks'&&selectedProject?selectedProject.title:route==='projects'?'Проекты по направлениям и ход выполнения поручений.':'Сроки, исполнители и текущий статус поручений.')+'</p></div>'+add+'</div><div class="sectionbar"><button class="ghost" data-action="reload">Обновить</button>'+ (selected?'<button class="ghost" data-action="all">Все проекты</button>':'')+'</div>'+(route==='tasks'?taskControls():directionControls())+(route==='tasks'&&taskView==='board'?board():'<section class="'+(route==='projects'?'atlas-grid':'panel')+'">'+list+'</section>')+'<div class="actions">'+(cursor?'<button class="ghost" data-action="first">Первая страница</button>':'')+(rows.length===(route==='projects'?40:10)?'<button class="ghost" data-action="next">Следующая страница</button>':'')+'</div>';
}
function renderHome(){
 if(neonCalendarOnly){
  root.innerHTML='<div class="page-head"><div><div class="eyebrow">ЛИЧНАЯ ПОВЕСТКА</div><h1>Мой день</h1><p>Календарь, консультации и объявления.</p></div></div><section class="panel panel-pad"><h2>Сегодня</h2><div class="actions"><button class="ghost" data-route="calendar">Календарь</button><button class="ghost" data-route="announcements">Объявления</button><button class="ghost" data-action="event-reminders">Напоминания</button></div></section>';
  return;
 }
 const unfinished=rows.filter(r=>!['done','declined','cancelled'].includes(r.state));
 const next=unfinished.find(r=>r.performers.some(p=>p.id===context.userId&&['assigned','in_progress'].includes(p.state)))||unfinished[0];
 const done=rows.filter(r=>r.state==='done').length;
 const action=next?'<button class="focus-action" data-action="detail" data-id="'+esc(next.id)+'">Открыть поручение '+I('arrow')+'</button>':'<button class="focus-action" data-route="projects">К проектам '+I('arrow')+'</button>';
 root.innerHTML=`<div class="page-head home-head"><div><div class="eyebrow"><span class="date-dot"></span> ЛИЧНАЯ ПОВЕСТКА</div><h1>Мой день<span class="heading-point">.</span></h1><p>Все важное из твоих проектов и команды.</p></div><div class="home-head-actions"><button class="ghost" data-action="reload">Обновить</button><button class="btn" data-route="tasks" data-mine="true">Мои задачи</button></div></div>
 <div class="unified-overview"><section class="focus-card"><div class="focus-copy"><span class="focus-label"><i></i> В ФОКУСЕ</span><h2>${esc(next?.title||'Нет активных поручений на этой странице')}</h2><p>${next?esc(niceDate(next.due_at)):'Открой список задач или проектов.'}</p>${action}</div><div class="focus-graphic" aria-hidden="true"><span class="orbit-line orbit-1"></span><span class="orbit-line orbit-2"></span><span class="orbit-line orbit-3"></span><span class="orbit-bead bead1"></span><span class="orbit-bead bead2"></span><span class="orbit-bead bead3"></span><span class="orbit-core">${I('task')}</span></div><div class="focus-index">01 <span>/</span> БРИФ</div></section>
 <section class="panel day-summary"><div class="summary-top"><div><div class="eyebrow">МОЯ АКТИВНОСТЬ</div><h2>Личный обзор</h2></div></div><div class="summary-numbers"><button data-route="tasks" data-mine="true"><b>${rows.length}</b><span>поручений на странице</span>${I('chev')}</button><button data-route="tasks" data-mine="true"><b>${unfinished.length}</b><span>активных на странице</span>${I('chev')}</button><button data-route="tasks" data-mine="true"><b>${done}</b><span>завершено на странице</span>${I('chev')}</button></div><div class="summary-foot">Показатели только по первой странице, без оценки общей продуктивности.</div></section></div>
 <div class="home-main"><section class="panel day-tasks"><div class="panel-head"><h2>Мои поручения</h2><button class="text-btn" data-route="tasks">Все задачи</button></div>${rows.map(row=>'<div class="row"><button class="task-open" style="min-width:0;overflow-wrap:anywhere;text-align:left" data-action="detail" data-id="'+esc(row.id)+'">'+esc(row.title)+'</button>'+badge(row.state)+'</div>').join('')||'<p class="empty">Нет записей.</p>'}</section><section class="panel panel-pad"><h2>Сегодня</h2><p class="muted">Календарь и объявления доступны. Мессенджер пока не подключен.</p><div class="actions"><button class="ghost" data-route="calendar">Календарь</button><button class="ghost" data-route="announcements">Объявления</button><button class="ghost" data-action="event-reminders">Напоминания</button></div>${reminderPage?reminderPage.items.slice(0,3).map(r=>'<div class="row"><div class="row-main"><strong style="overflow-wrap:anywhere">'+esc(r.title)+'</strong><small>'+esc(niceDate(r.starts_at))+'</small></div></div>').join('')||'<p class="small muted">Нет актуальных напоминаний.</p>':'<p class="small muted">Напоминания можно проверить отдельно.</p>'}</section></div>`;
}
function renderAnnouncements(){
 const list=announcementRows.map(r=>'<button class="news-item" data-action="announcement-detail" data-id="'+esc(r.id)+'"><span class="iconbox">'+I('flag')+'</span><span><strong style="overflow-wrap:anywhere">'+esc(r.title)+'</strong><small>'+esc(niceDate(r.created_at))+' · '+(r.acknowledged_at?'Ознакомление подтверждено':r.can_acknowledge?'Требуется ознакомление':'Просмотр')+'</small></span></button>').join('');
 root.innerHTML='<div class="page-head"><div><div class="eyebrow">УНИВЕРСИТЕТСКОЕ ПРОСТРАНСТВО</div><h1>Объявления</h1><p>Общие и адресные объявления, консультации.</p></div><div class="actions"><button class="ghost" data-route="home">Главная</button><button class="ghost" data-action="reload">Обновить</button>'+(canPublishEvent()?'<button class="btn" data-action="create-announcement">Новое объявление</button>':'')+'</div></div><section class="panel brief-news">'+(list||'<p class="empty">Нет объявлений.</p>')+'</section><div class="actions">'+(cursor?'<button class="ghost" data-action="first">Первая страница</button>':'')+(announcementRows.length===20?'<button class="ghost" data-action="next">Еще объявления</button>':'')+'</div>';
}
function announcementDetail(r){
 showDialog(r.title,'<p class="small">'+esc(niceDate(r.created_at))+'</p>'+(r.event_start?'<p>Начало консультации: '+esc(niceDate(r.event_start))+'</p>':'')+'<p class="detail-text" style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(r.body)+'</p>'+(r.acknowledged_at?'<p class="pill">Ознакомление подтверждено</p><p class="small">'+esc(niceDate(r.acknowledged_at))+'</p>':r.can_acknowledge?'<button class="btn" data-action="acknowledge-announcement" data-id="'+esc(r.id)+'">Ознакомился</button>':''));
}
function createAnnouncement(){
 if(!canPublishEvent())return;
 recipientAfter=null;recipientChoices.clear();
 showDialog('Новое объявление','<form class="form" id="create-announcement" data-id="'+crypto.randomUUID()+'"><label>Адресаты<select class="field" name="audience"><option value="all">Все активные внутренние участники</option><option value="selected">Выбранные участники</option></select></label><div id="recipient-picker" hidden><p id="recipient-count" class="small" role="status">Выбрано 0 из 30</p><div id="recipient-list"></div><button type="button" class="ghost" data-action="first-recipients" hidden>Первая страница</button><button type="button" class="ghost" data-action="more-recipients">Загрузить участников</button></div><label>Название<input class="input-full" name="title" required minlength="2" maxlength="180"></label><label>Текст<textarea name="description" required maxlength="2000"></textarea></label><button class="btn" type="submit">Опубликовать объявление</button></form>');
}
async function loadRecipients(){
 const form=$('#create-announcement');if(!form||form.elements.audience.value!=='selected')return;
 const page=await call('access/members',{state:'active',after:recipientAfter,pageSize:40});
 if(!Array.isArray(page))throw Error('Invalid recipient directory');
 const list=$('#recipient-list');
 const visible=page.filter(r=>r.role!=='external');
 list.innerHTML=visible.map(r=>'<label><input type="checkbox" name="recipient" value="'+esc(r.user_id)+'" '+(recipientChoices.has(r.user_id)?'checked':'')+'>'+esc(r.display_name)+'</label>').join('')||'<p class="small muted">Нет внутренних участников на этой странице.</p>';
 recipientAfter=page.length===40?page.at(-1).user_id:null;
 const next=form.querySelector('[data-action="more-recipients"]');
 next.hidden=!recipientAfter;next.textContent='Следующая страница';
 form.querySelector('[data-action="first-recipients"]').hidden=false;
}
function timetableImport(){
 showDialog('Импорт расписания','<form class="form" id="import-timetable"><p class="small">Сверьте полную неделю с <a href="https://www.asu.ru/timetable/students/" target="_blank" rel="noopener noreferrer">официальным расписанием АлтГУ</a>. Время кампуса Asia/Barnaul. Повторный импорт заменяет активные занятия выбранной группы и недели. Не вводите имена или контакты.</p><label>Группа<input class="input-full" name="group" maxlength="80" required></label><label>Понедельник недели<input class="input-full" name="week" type="date" required></label><label>Ссылка на группу АлтГУ (необязательно)<input class="input-full" name="source" type="url" maxlength="200" placeholder="https://www.asu.ru/timetable/students/…"></label><button class="ghost" type="button" data-action="preview-timetable">Получить из АлтГУ</button><button class="ghost" type="button" data-action="refresh-timetable">Обновить без удаления</button><p class="small muted">Безопасное обновление добавляет занятия только в уже сохраненную неделю. Удаления и пересечения требуют ручной проверки.</p><p class="small muted" id="timetable-status" role="status">Получение не меняет сохраненное расписание.</p><label>Занятия из парсера или вручную (день, начало, конец, название, аудитория)<p class="small muted">Вставьте содержимое официального файла iCal (кнопка Экспорт в iCal на странице группы), полную таблицу Markdown с заголовками День | Начало | Конец | Название | Аудитория или строки с разделителем TAB. Из iCal сохраняются только занятия выбранной недели, время и аудитории, без имен преподавателей. Проверьте группу и неделю по источнику.</p><textarea name="entries" required maxlength="48000" placeholder="1&#9;09:00&#9;10:30&#9;Название занятия&#9;Аудитория"></textarea></label><label><input type="checkbox" name="confirmed" required>Подтверждаю полноту недели</label><button class="btn" type="submit">Импортировать</button></form>');
}
async function eventReminders(after=null){
 const page=await call('work/event-reminders',{after,pageSize:20});
 if(!page||!Array.isArray(page.items))throw Error('Invalid reminder page');
 reminderPage=page;
 const settings=[ [0,'Отключены'],[15,'За 15 минут'],[60,'За час'],[1440,'За сутки'] ];
 const options=settings.map(([m,label])=>'<option value="'+m+'" '+(page.minutes===m?'selected':'')+'>'+label+'</option>').join('');
 const items=page.items.map(r=>'<div class="row"><span class="row-main"><strong style="overflow-wrap:anywhere">'+esc(r.title)+'</strong><small>'+esc(niceDate(r.starts_at))+' · '+esc(r.location||'Место не указано')+'</small></span><button class="ghost" data-action="ack-reminder" data-id="'+esc(r.id)+'" data-version="'+esc(r.version)+'">Прочитано</button></div>').join('');
 showDialog('Напоминания','<p class="small muted">О событиях, на которые вы записаны. Показываются при открытии БРИФ и обновлении. Внешние уведомления не отправляются.</p><form class="form" id="reminder-preference"><label>Напоминать<select class="field" name="minutes">'+options+'</select></label><button class="btn" type="submit">Сохранить настройку</button></form>'+items+(items?'':'<p class="empty">Нет актуальных напоминаний.</p>')+'<div class="actions">'+(after?'<button class="ghost" data-action="event-reminders">Первая страница</button>':'')+(page.items.length===20?'<button class="ghost" data-action="next-reminders" data-after="'+esc(page.items.at(-1).id)+'">Еще напоминания</button>':'')+'</div>');
}
function eventDetail(r){
 showDialog(r.title,'<p class="eyebrow">'+(r.kind==='consultation'?'Консультация':'Мероприятие')+'</p><p>'+esc(niceDate(r.starts_at))+' — '+esc(niceDate(r.ends_at))+'</p><p style="overflow-wrap:anywhere">'+esc(r.location||'Место не указано')+'</p><p class="detail-text" style="overflow-wrap:anywhere">'+esc(r.description||'Описание не указано')+'</p>'+(r.has_announcement?'<p class="pill">Объявление создано</p>':'')+'<p class="muted">Записано '+esc(r.signup_count)+(r.capacity==null?' (без ограничения)':' из '+esc(r.capacity))+'</p>'+(r.cancelled_at?'<p class="pill">Событие отменено</p>':r.registered?'<p class="pill">Вы записаны</p>'+(r.can_signup?'<button class="ghost" data-action="export-event" data-id="'+esc(r.id)+'">В личный календарь (.ics)</button><p class="small muted">Файл можно открыть в календаре телефона или компьютера. Изменения в БРИФ не обновят импорт автоматически.</p><button class="ghost" data-action="confirm-withdraw-event" data-id="'+esc(r.id)+'">Отменить запись</button>':''):r.can_signup?(r.capacity!=null&&r.signup_count>=r.capacity?'<p class="muted">Свободных мест нет</p>':'<button class="btn" data-action="signup-event" data-id="'+esc(r.id)+'" data-version="'+esc(r.version)+'">Записаться</button>'):'')+(canPublishEvent()?'<div class="actions"><button class="ghost" data-action="event-participants" data-id="'+esc(r.id)+'">Участники</button></div>':'')+(canPublishEvent()&&!r.cancelled_at&&Date.parse(r.starts_at)>Date.now()?'<div class="actions"><button class="ghost" data-action="change-event" data-id="'+esc(r.id)+'">Изменить</button><button class="ghost" data-action="confirm-cancel-event" data-id="'+esc(r.id)+'">Отменить событие</button></div>':''));
}
async function eventParticipants(id,after=null){
 const r=eventRows.find(x=>x.id===id);if(!r||!canPublishEvent())return;
 const page=await call('work/event-participants',{eventId:id,after,pageSize:20});
 if(!Array.isArray(page))throw Error('Invalid participant page');
 const list=page.map(p=>'<div class="row"><span class="row-main"><strong style="overflow-wrap:anywhere">'+esc(p.display_name)+'</strong><small>'+esc(niceDate(p.registered_at))+'</small></span></div>').join('');
 showDialog('Участники', '<p style="overflow-wrap:anywhere">'+esc(r.title)+'</p>'+(list||'<p class="empty">Нет записей на этой странице.</p>')+'<div class="actions"><button class="ghost" data-action="event-detail" data-id="'+esc(id)+'">К событию</button>'+(after?'<button class="ghost" data-action="event-participants" data-id="'+esc(id)+'">Первая страница</button>':'')+(page.length===20?'<button class="ghost" data-action="event-participants" data-id="'+esc(id)+'" data-after="'+esc(page.at(-1).user_id)+'">Еще участники</button>':'')+'</div>');
}
function editEvent(r){
 const local=v=>localValue(v,selectedZone());
 showDialog('Изменить событие','<form class="form" id="change-event" data-id="'+esc(r.id)+'" data-version="'+esc(r.version)+'" data-kind="'+esc(r.kind)+'"><p class="small">Записи участников сохраняются. Для консультации появится новое объявление.</p><label>Название<input class="input-full" name="title" required minlength="2" maxlength="150" value="'+esc(r.title)+'"></label><label>Начало<input class="input-full" name="start" type="datetime-local" required value="'+esc(local(r.starts_at))+'"></label><label>Окончание<input class="input-full" name="end" type="datetime-local" required value="'+esc(local(r.ends_at))+'"></label><label>Место<input class="input-full" name="location" maxlength="150" value="'+esc(r.location)+'"></label><label>Количество мест<input class="input-full" name="capacity" type="number" min="1" max="2147483647" step="1" value="'+esc(r.capacity??'')+'"></label><label>Описание<textarea name="description" maxlength="1000">'+esc(r.description)+'</textarea></label><button class="btn" type="submit">Сохранить изменения</button></form>');
}
async function eventTemplates(after=null){
 if(!canPublishEvent())return;
 const page=await call('work/event-templates',{after,pageSize:20});
 if(!Array.isArray(page))throw Error('Invalid template page');
 templateRows=page;templateAfter=after;
 showDialog('Шаблоны мероприятий','<p class="small">Шаблон заполняет форму. Событие публикуется отдельно.</p>'+page.map(t=>'<div class="row"><div style="min-width:0;overflow-wrap:anywhere"><strong>'+esc(t.title)+'</strong><p class="small">'+esc(t.duration_minutes)+' мин.</p></div><div class="actions"><button class="ghost" data-action="use-template" data-id="'+esc(t.id)+'">Выбрать</button><button class="ghost" data-action="archive-template" data-id="'+esc(t.id)+'">В архив</button></div></div>').join('')+(page.length?'':'<p class="empty">Нет шаблонов.</p>')+'<div class="actions">'+(after?'<button class="ghost" data-action="event-templates">Первая страница</button>':'')+(page.length===20?'<button class="ghost" data-action="next-templates">Еще шаблоны</button>':'')+'<button class="btn" data-action="new-template">Новый шаблон</button></div>');
}
function newTemplate(){
 showDialog('Новый шаблон','<form class="form" id="save-event-template" data-id="'+crypto.randomUUID()+'"><label>Тип<select class="field" name="kind"><option value="event">Мероприятие</option><option value="consultation">Консультация</option></select></label><label>Название<input class="input-full" name="title" minlength="2" maxlength="150" required></label><label>Продолжительность в минутах<input class="input-full" name="durationMinutes" type="number" min="1" max="1440" step="1" value="60" required></label><label>Место<input class="input-full" name="location" maxlength="150"></label><label>Количество мест<input class="input-full" name="capacity" type="number" min="1" max="2147483647" step="1"></label><label>Описание<textarea name="description" maxlength="1000"></textarea></label><button class="btn" type="submit">Сохранить шаблон</button></form>');
}
function createEvent(template=null){
 if(!canPublishEvent())return;
 showDialog('Новое событие','<form class="form" id="create-event" data-id="'+crypto.randomUUID()+'"><p class="small">Событие увидят все активные внутренние участники вуза. Для консультации автоматически создается объявление.</p><label>Тип<select class="field" name="kind"><option value="event">Мероприятие</option><option value="consultation">Консультация</option></select></label><label>Название<input class="input-full" name="title" required minlength="2" maxlength="150"></label><label>Начало<input class="input-full" name="start" type="datetime-local" required></label><label>Окончание<input class="input-full" name="end" type="datetime-local" required></label><label>Место<input class="input-full" name="location" maxlength="150"></label><label>Количество мест (необязательно)<input class="input-full" name="capacity" type="number" min="1" max="2147483647" step="1"></label><label>Описание<textarea name="description" maxlength="1000"></textarea></label><button class="btn" type="submit">Опубликовать событие</button></form>');
 if(template){
  const f=$('#create-event');for(const k of ['kind','title','location','description','capacity'])f.elements[k].value=template[k]??'';
  f.dataset.duration=String(template.duration_minutes);
 }
}
async function load(){
 try{await loadPage()}catch(e){
  if(active()&&available.has(route)&&![401,403].includes(e.status)){
   rows=[];eventRows=[];lessonRows=[];announcementRows=[];modal.close();markRoute();
   root.innerHTML='<div class="page-head"><div><div class="eyebrow">РАБОЧЕЕ ПРОСТРАНСТВО</div><h1>'+({home:'Мой день',projects:'Проекты',tasks:'Поручения',calendar:'Календарь',announcements:'Объявления'}[route])+'</h1></div></div><section class="panel"><p role="alert">Не удалось загрузить данные. Повторите загрузку.</p><button class="ghost" data-action="reload">Повторить загрузку</button></section>';
  }
  throw e;
 }
}
async function loadPage(){
 if(!active())return;
 const args={after:cursor};
 if(route==='announcements'){const page=await call('work/announcements',{...args,pageSize:20});if(!Array.isArray(page))throw Error('Invalid announcement page');announcementRows=page;render();return}
 if(route==='projects')args.directionId=directionFilter;
 if(route==='tasks'){args.projectId=selected;args.state=taskFilter;args.mine=mineOnly;args.reviewOnly=reviewOnly;}
 if(route==='calendar'){
  const {start,end}=weekBounds();args.start=utc(start);args.end=utc(end);args.pageSize=10;
  const [tasks,events,lessons]=await Promise.all([call('work/calendar',args),call('work/events',{start:args.start,end:args.end,after:eventCursor,pageSize:20}),call('work/timetable',{start:args.start,end:args.end,after:lessonCursor,pageSize:20})]);
  if(!Array.isArray(tasks)||!Array.isArray(events)||!Array.isArray(lessons))throw Error('Invalid calendar page');
  rows=tasks;eventRows=events;lessonRows=lessons;render();return;
 }
 if(route==='home'&&neonCalendarOnly){
  rows=[];reminderPage=await call('work/event-reminders',{pageSize:3});render();return;
 }
 if(route==='home'){
  const [tasks,reminders]=await Promise.all([call('work/tasks',{mine:true,pageSize:10}),call('work/event-reminders',{pageSize:3}).catch(e=>{if([401,403].includes(e.status))throw e;return null})]);
  rows=tasks;reminderPage=reminders;
 }else rows=await call('work/'+route,args);
 if(!Array.isArray(rows))throw Error('Invalid page');
 render();
}
function detailTabs(row,activeTab){
 return '<div class="detail-tabs">'+[['detail','О задаче'],['results','Результаты'],['history','История']].map(([a,t])=>'<button class="chip '+(a===activeTab?'active':'')+'" aria-pressed="'+(a===activeTab)+'" data-action="'+a+'" data-id="'+esc(row.id)+'">'+t+'</button>').join('')+'</div>';
}
function externalLink(value){
 try{
  const u=new URL(value);
  if(u.protocol!=='https:'||u.username||u.password||u.port||!value.startsWith('https://')||/[\\\\\s]/u.test(value))return '';
  return '<p style="overflow-wrap:anywhere"><a href="'+esc(u.href)+'" target="_blank" rel="noopener noreferrer">'+esc(value)+'</a></p>';
 }catch{return ''}
}
async function results(row,append=false){
 const page=await call('work/results',{taskId:row.id,beforeVersion:append?resultRows.at(-1)?.submitted_version:null,pageSize:10});
 if(!Array.isArray(page))throw Error('Invalid results page');
 resultTask=row.id;resultRows=append?[...resultRows,...page]:page;
 showDialog(row.title,detailTabs(row,'results')+'<p class="small muted">История отправленных результатов. Внешние материалы открываются отдельно и не проверяются БРИФ.</p>'+ (resultRows.map(r=>'<div class="comment"><div style="min-width:0;overflow-wrap:anywhere"><strong>'+esc(r.actor_name)+'</strong><p>'+esc(r.result_text||'Без текстового описания')+'</p>'+r.links.map(externalLink).join('')+'<small>Версия '+esc(r.submitted_version)+' · '+esc(niceDate(r.created_at))+'</small></div></div>').join('')||'<p class="empty">Результаты пока не отправлены.</p>')+(page.length===10?'<button class="ghost" data-action="more-results">Еще результаты</button>':''));
}
function detail(row){
 dialogTask=row;
 const own=row.performers.find(p=>p.id===context.userId);
 const open=!['done','declined','cancelled'].includes(row.state);
 const actions=[];
 if(open&&own?.state==='assigned')actions.push(['accept','Принять']);
 if(open&&own?.state==='in_progress')actions.push(['submit','На проверку']);
 if(open&&['assigned','in_progress'].includes(own?.state))actions.push(['decline','Отказаться']);
 if(row.can_review&&row.state==='review')actions.push(['approve','Одобрить'],['return','Вернуть']);
 showDialog(row.title,detailTabs(row,'detail')+badge(row.state)+'<p class="detail-text" style="white-space:pre-wrap;overflow-wrap:anywhere">'+esc(row.description)+'</p><p class="small">'+esc(niceDate(row.due_at))+'</p><h3>Исполнители</h3>'+row.performers.map(p=>'<div class="performer-row" style="flex-wrap:wrap"><strong style="min-width:0;overflow-wrap:anywhere">'+esc(p.name)+'</strong>'+badge(p.state)+(p.reason?'<small style="flex-basis:100%;overflow-wrap:anywhere">'+esc(p.reason)+'</small>':'')+'</div>').join('')+'<div class="actions">'+actions.map(([a,t])=>'<button class="btn" data-action="transition" data-id="'+esc(row.id)+'" data-transition="'+a+'">'+t+'</button>').join('')+'</div>');
}
async function create(){
 if(!manager())return;
 if(route==='projects'){
  showDialog('Новый проект','<form class="form" id="create-project"><label>Название<input class="input-full" required minlength="2" maxlength="150" name="title"></label><label>Направление<select class="field" required name="direction">'+(context.directions||[]).map(d=>'<option value="'+esc(d.id)+'">'+esc(d.name)+'</option>').join('')+'</select></label><label>Описание<textarea name="description" maxlength="500"></textarea></label><label>Срок<input class="input-full" name="due" type="datetime-local"></label><button class="btn" type="submit">Создать проект</button></form>');
 }else{
  projectAfter=null;memberAfter=null;chosen.clear();chosenNames.clear();candidateQuery='';projects=[];members=[];
  await projectChoices(false);
  if(selected&&selectedProject?.can_manage&&!projects.some(p=>p.id===selected))projects.unshift(selectedProject);
  if(!projects.length){notice('Нет доступных проектов.');return}
  showDialog('Новое поручение','<form class="form" id="create-task"><label>Название<input class="input-full" required minlength="2" maxlength="150" name="title"></label><label>Проект<select class="field" required name="project">'+projects.map(p=>'<option value="'+esc(p.id)+'" '+(p.id===selected?'selected':'')+'>'+esc(p.title)+'</option>').join('')+'</select></label><button type="button" class="ghost" data-action="more-projects" '+(!projectAfter?'hidden':'')+'>Еще проекты</button><label>Описание<textarea name="description" maxlength="8000"></textarea></label><label>Срок<input class="input-full" name="due" type="datetime-local"></label><fieldset><legend>Равноправные исполнители</legend><label>Поиск по имени<input class="input-full" name="candidateQuery" maxlength="100" autocomplete="off"></label><button type="button" class="ghost" data-action="search-candidates">Найти участников</button><div id="chosen-candidates"></div><div id="candidate-list"></div><button type="button" class="ghost" data-action="more-candidates" hidden>Еще участники</button><p class="small" id="candidate-count" role="status"></p></fieldset><button class="btn" type="submit">Назначить</button></form>');
  await candidateChoices(false);
 }
}
async function projectChoices(append){
 const page=await call('work/managed-projects',{after:append?projectAfter:null,pageSize:40});
 if(!Array.isArray(page))throw Error('Invalid project page');
 projects=append?[...projects,...page.filter(p=>!projects.some(q=>q.id===p.id))]:page;
 projectAfter=page.length===40?page.at(-1).id:null;
 const f=$('#create-task');
 if(f){
  const value=f.elements.project.value;
  f.elements.project.innerHTML=projects.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.title)+'</option>').join('');
  if(projects.some(p=>p.id===value))f.elements.project.value=value;
  f.querySelector('[data-action="more-projects"]').hidden=!projectAfter;
 }
}
function renderChosen(){
 const list=$('#chosen-candidates');if(!list)return;
 list.innerHTML=[...chosen].map(id=>'<button type="button" class="chip" data-action="remove-candidate" data-id="'+esc(id)+'" aria-label="Убрать '+esc(chosenNames.get(id)||'участника')+'">'+esc(chosenNames.get(id)||'Участник')+' ×</button>').join(' ');
 $('#candidate-count').textContent='Выбрано '+chosen.size+' из 30';
}
async function candidateChoices(append,search=false){
 const f=$('#create-task');if(!f)return;
 const projectId=f.elements.project.value;
 if(!append){memberAfter=null;members=[];if(!search){chosen.clear();chosenNames.clear();candidateQuery='';f.elements.candidateQuery.value=''}$('#candidate-list').textContent='Загрузка участников…';f.querySelector('[data-action="more-candidates"]').hidden=true;renderChosen()}
 let page;
 try{page=await call('work/candidates',{projectId,after:append?memberAfter:null,pageSize:40,query:candidateQuery})}catch(e){if(!append)$('#candidate-list').textContent='Не удалось загрузить участников. Повторите поиск.';throw e}
 if(!Array.isArray(page)||f.elements.project.value!==projectId)throw Error('Invalid candidate page');
 members=append?[...members,...page.filter(p=>!members.some(m=>m.user_id===p.user_id))]:page;
 memberAfter=page.length===40?page.at(-1).user_id:null;
 $('#candidate-list').innerHTML=members.map(p=>'<label><input type="checkbox" name="assignees" value="'+esc(p.user_id)+'" '+(chosen.has(p.user_id)?'checked':'')+'>'+esc(p.display_name)+'</label>').join('')||'<p class="empty">Нет доступных участников.</p>';
 f.querySelector('[data-action="more-candidates"]').hidden=!memberAfter;
 renderChosen();
}
async function history(row,append=false){
 const page=await call('work/history',{taskId:row.id,after:append?historyRows.at(-1)?.id:null,pageSize:20});
 if(!Array.isArray(page))throw Error('Invalid history page');
 historyTask=row.id;historyRows=append?[...historyRows,...page]:page;
 const actions={'task.create':'Поручение создано','task.accept':'Принято','task.submit':'Передано на проверку','task.decline':'Отказ','task.approve':'Результат одобрен','task.return':'Возвращено на доработку'};
 showDialog(row.title,detailTabs(row,'history')+ (historyRows.length?historyRows.map(x=>'<div class="comment"><div><strong>'+esc(actions[x.action]||x.action)+'</strong><p>'+esc(x.actor_name)+'</p>'+(x.reason?'<p>'+esc(x.reason)+'</p>':'')+'<small>'+esc(niceDate(x.created_at))+'</small></div></div>').join(''):'<p class="empty">История пока пуста.</p>')+(page.length===20?'<button class="ghost" data-action="more-history">Еще события</button>':''));
}
document.addEventListener('change',e=>{
 const eventForm=e.target.closest('#create-event');
 if(eventForm&&e.target.name==='start'&&eventForm.dataset.duration){
  const start=inputDate(e.target.value),end=new Date(+start+Number(eventForm.dataset.duration)*60000);
  if(Number.isFinite(+end))eventForm.elements.end.value=localValue(end,selectedZone());
 }
 const noticeForm=e.target.closest('#create-announcement');
 if(noticeForm){
  if(e.target.name==='audience'){$('#recipient-picker').hidden=e.target.value!=='selected';return}
  if(e.target.name==='recipient'){
   if(e.target.checked&&recipientChoices.size>=30){e.target.checked=false;notice('Не более 30 адресатов');return}
   if(e.target.checked)recipientChoices.set(e.target.value,true);else recipientChoices.delete(e.target.value);
   $('#recipient-count').textContent='Выбрано '+recipientChoices.size+' из 30';
  }
  return;
 }
 const f=e.target.closest('#create-task');if(!f)return;
 if(e.target.name==='project'){void exclusive(()=>candidateChoices(false));return}
 if(e.target.name==='assignees'){
  if(e.target.checked&&chosen.size>=30){e.target.checked=false;notice('Не более 30 исполнителей');return}
  if(e.target.checked){chosen.add(e.target.value);chosenNames.set(e.target.value,members.find(p=>p.user_id===e.target.value)?.display_name)}else{chosen.delete(e.target.value);chosenNames.delete(e.target.value)}
  renderChosen();
 }
});
async function mutate(taskId,action,reason,result=null){
 const row=findTask(taskId);if(!row)return;
 try{if(result){await call('work/submit-result',{taskId,version:row.version,...result})}else{await call('work/task-action',{taskId,action,version:row.version,reason})}}
 catch(e){if(e.status===409){dialogTask=null;modal.close();await load();notice('Поручение изменено другим участником. Данные обновлены. Повторите действие вручную.');return}throw e}
 await load();const updated=rows.find(r=>r.id===taskId)||(await call('work/task-detail',{taskId}))[0];if(updated)detail(updated);else{dialogTask=null;modal.close()};
 notice('Изменение подтверждено сервером');
}
async function exclusive(fn){
 if(busy||!active())return;
 busy=true;
 if(available.has(route))clearNotice();
 root.setAttribute('aria-busy','true');
 const controls=[...document.querySelectorAll('button')].filter(b=>!b.disabled);
 for(const b of controls)b.disabled=true;
 const fields=[...modal.querySelectorAll('input,select,textarea')].filter(x=>!x.disabled);
 for(const x of fields)x.disabled=true;
 try{await fn()}catch(e){fail(e)}finally{busy=false;for(const b of controls)if(b.isConnected)b.disabled=false;for(const x of fields)if(x.isConnected)x.disabled=false;root.setAttribute('aria-busy','false')}
}
document.addEventListener('click',e=>{
 const b=e.target.closest('button');if(!b||b.disabled||busy)return;
 const a=b.dataset.action;
 if(a==='close'){if(!busy)dismissDialog();return}
 if(!modal.open)pendingFocus={action:a,id:b.dataset.id,route:b.dataset.route,element:b};
 if(!a&&!b.dataset.route)return;
 void exclusive(async()=>{
  if(b.dataset.route){if(!available.has(b.dataset.route))return;clearNotice();route=b.dataset.route;selected=null;selectedProject=null;dialogTask=null;cursor=null;taskFilter=null;mineOnly=b.dataset.mine==='true';reviewOnly=false;directionFilter=null;if(route==='calendar'){weekOffset=0;eventCursor=null;lessonCursor=null;dayIndex=todayIndex()}modal.close();await load();return}
  if(a==='reload'){if(route==='calendar'||route==='announcements'){cursor=null;eventCursor=null;lessonCursor=null}await load();return}
  if(route==='announcements'&&(a==='first'||a==='next')){cursor=a==='next'?announcementRows.at(-1)?.id:null;await load();return}
  if(route==='announcements'&&a==='announcement-detail'){
   const id=b.dataset.id,page=await call('work/announcement-detail',{announcementId:id});
   if(!Array.isArray(page))throw Error('Invalid announcement detail');
   if(!page.length){modal.close();cursor=null;await load();notice('Объявление обновлено или больше недоступно');return}
   const r=page[0];announcementRows=announcementRows.map(x=>x.id===id?r:x);announcementDetail(r);return
  }
  if(route==='announcements'&&a==='create-announcement'){createAnnouncement();return}
  if(route==='announcements'&&a==='more-recipients'){await loadRecipients();return}
  if(route==='announcements'&&a==='first-recipients'){recipientAfter=null;await loadRecipients();return}
  if(route==='announcements'&&a==='acknowledge-announcement'){const id=b.dataset.id;const result=await call('work/acknowledge-announcement',{announcementId:id});if(!result?.acknowledged_at)throw Error('Invalid receipt');const r=announcementRows.find(x=>x.id===id);if(r){r.acknowledged_at=result.acknowledged_at;render();announcementDetail(r)}return}
  if(route==='calendar'&&a==='week'){const shift=Number(b.dataset.offset);if(shift===1||shift===-1){weekOffset+=shift;cursor=null;eventCursor=null;lessonCursor=null;await load()}return}
  if(route==='calendar'&&a==='today'){weekOffset=0;dayIndex=todayIndex();cursor=null;eventCursor=null;lessonCursor=null;await load();return}
  if(route==='calendar'&&a==='day'){const i=Number(b.dataset.day);if(Number.isInteger(i)&&i>=0&&i<7){dayIndex=i;render()}return}
  if(route==='calendar'&&(a==='event-first'||a==='event-next')){eventCursor=a==='event-next'?eventRows.at(-1)?.id:null;await load();return}
  if(route==='calendar'&&(a==='lesson-first'||a==='lesson-next')){lessonCursor=a==='lesson-next'?lessonRows.at(-1)?.id:null;await load();return}
  if(route==='calendar'&&a==='lesson-detail'){const r=lessonRows.find(x=>x.id===b.dataset.id);if(r)showDialog(r.title,'<p>'+esc(niceDate(r.starts_at))+' · '+esc(niceDate(r.ends_at))+'</p><p>'+esc(r.location)+'</p><p class="small">'+esc(r.group_name)+'</p><p class="small">Источник: расписание АлтГУ, проверенный ручной импорт.</p>');return}
  if(route==='calendar'&&a==='import-timetable'){if(canPublishEvent())timetableImport();return}
  if(route==='calendar'&&a==='refresh-timetable'){
   const f=$('#import-timetable'),status=$('#timetable-status');
   if(!f||!canPublishEvent())return;
   const group=f.elements.group.value.trim(),week=f.elements.week.value,source=f.elements.source.value.trim();
   if(!group||!week||!source){status.textContent='Укажите группу, понедельник и ссылку на расписание.';return}
   if(!f.elements.confirmed.checked){status.textContent='Подтвердите полноту недели и повторите обновление без удаления.';return}
   f.elements.confirmed.checked=false;
   if(f.dataset.preview){f.elements.entries.value='';delete f.dataset.preview;delete f.dataset.revision;}
   status.textContent='Проверяем свежий источник…';
   try{
    const result=await call('work/refresh-timetable',{group,week,source,confirmed:true});
    if(result.status==='requires_review'){status.textContent='Нужна ручная проверка. Получите расписание и сравните изменения. Сохраненные данные не изменены.';return}
    if(!['updated','unchanged'].includes(result.status)||!Number.isSafeInteger(result.activated)||result.retired!==0)throw Error('Invalid refresh');
    modal.close();lessonCursor=null;await load();notice(result.status==='updated'?'Добавлено занятий '+result.activated:'Расписание уже актуально');
   }catch(e){if([401,403].includes(e.status))throw e;status.textContent='Не удалось обновить расписание. Проверьте актуальную неделю.'}
   return;
  }
  if(route==='calendar'&&a==='preview-timetable'){
   const f=$('#import-timetable'),status=$('#timetable-status');
   if(!f||!canPublishEvent())return;
   const group=f.elements.group.value.trim(),week=f.elements.week.value,source=f.elements.source.value.trim();
   f.elements.confirmed.checked=false;
   if(f.dataset.preview){f.elements.entries.value='';delete f.dataset.preview;delete f.dataset.revision;}
   if(!group||!week||!source){status.textContent='Укажите группу, понедельник и ссылку на расписание.';return}
   status.textContent='Получаем официальное расписание…';
   try{
    const preview=await call('work/preview-timetable',{group,week,source});
    if(preview.group!==group||preview.week!==week||!Array.isArray(preview.entries)||!preview.entries.length)throw Error('Invalid preview');
    f.elements.entries.value=preview.entries.map(r=>[r.day,r.start,r.end,r.title,r.location].join('\t')).join('\n');
    if(!/^[0-9a-f]{64}$/.test(preview.revision)||!Number.isSafeInteger(preview.previousCount))throw Error('Invalid revision');
    f.dataset.preview=JSON.stringify([group,week,source]);
    f.dataset.revision=preview.revision;
    const diff=preview.diff;
    if(!diff||!['added','removed','retained'].every(k=>Number.isSafeInteger(diff[k])&&diff[k]>=0))throw Error('Invalid diff');
    status.textContent='Получено занятий '+preview.entries.length+'. Добавится '+diff.added+', исчезнет '+diff.removed+', останется '+diff.retained+'. '+(diff.removed?'Внимание, проверьте удаляемые занятия. ':'')+'Сверьте полную неделю, затем подтвердите импорт.';
    const previous=preview.lastProvenance;
    if(previous&&Number.isFinite(Date.parse(previous.checked_at)))status.textContent+=' Последняя принятая версия '+new Date(previous.checked_at).toLocaleString('ru-RU',{timeZone:'Asia/Barnaul'})+' (время кампуса).';
   }catch(e){if([401,403].includes(e.status))throw e;status.textContent=e.code==='timetable_source_disabled'?'Автополучение не настроено. Можно вставить официальный iCal вручную.':'Не удалось получить корректное расписание. Сохраненные данные не изменены.'}
   return;
  }
  if(route==='calendar'&&a==='event-detail'){
   const id=b.dataset.id, page=await call('work/event-detail',{eventId:id});
   if(!Array.isArray(page))throw Error('Invalid event detail');
   if(!page.length){modal.close();eventCursor=null;await load();notice('Событие больше недоступно');return}
   const r=page[0];eventRows=eventRows.map(x=>x.id===id?r:x);eventDetail(r);return
  }
  if(['home','calendar'].includes(route)&&a==='event-reminders'){await eventReminders();return}
  if(['home','calendar'].includes(route)&&a==='next-reminders'){await eventReminders(b.dataset.after);return}
  if(['home','calendar'].includes(route)&&a==='ack-reminder'){
   try{await call('work/acknowledge-reminder',{eventId:b.dataset.id,version:Number(b.dataset.version)})}
   catch(e){if(e.status!==409)throw e;notice('Событие изменилось. Напоминания обновлены.')}
   await eventReminders();if(route==='home')render();return
  }
  if(route==='calendar'&&a==='timezone'){timezoneDialog();return}
  if(route==='calendar'&&a==='create-event'){createEvent();return}
  if(route==='calendar'&&a==='event-templates'){await eventTemplates();return}
  if(route==='calendar'&&a==='next-templates'){await eventTemplates(templateRows.at(-1)?.id);return}
  if(route==='calendar'&&a==='new-template'){newTemplate();return}
  if(route==='calendar'&&a==='use-template'){const t=templateRows.find(x=>x.id===b.dataset.id);if(t)createEvent(t);return}
  if(route==='calendar'&&a==='archive-template'){const t=templateRows.find(x=>x.id===b.dataset.id);if(t)showDialog('Перенести шаблон в архив?','<p>'+esc(t.title)+'</p><p class="small">Опубликованные события не изменятся.</p><button class="btn" data-action="confirm-archive-template" data-id="'+esc(t.id)+'">В архив</button>');return}
  if(route==='calendar'&&a==='confirm-archive-template'){await call('work/archive-event-template',{templateId:b.dataset.id});await eventTemplates(templateAfter);return}
  if(route==='calendar'&&a==='change-event'){const r=eventRows.find(x=>x.id===b.dataset.id);if(r&&canPublishEvent())editEvent(r);return}
  if(route==='calendar'&&a==='confirm-cancel-event'){const r=eventRows.find(x=>x.id===b.dataset.id);if(r&&canPublishEvent())showDialog('Отменить событие?','<p>Записи участников сохранятся в истории. Новая запись будет закрыта.</p><button class="btn" data-action="cancel-event" data-id="'+esc(r.id)+'" data-version="'+esc(r.version)+'">Подтвердить отмену</button>');return}
  if(route==='calendar'&&a==='cancel-event'){await call('work/cancel-event',{eventId:b.dataset.id,version:Number(b.dataset.version)});modal.close();await load();notice('Событие отменено');return}
  if(route==='calendar'&&a==='export-event'){
   const file=await call('work/export-event',{eventId:b.dataset.id});
   if(file?.filename!=='brief-event.ics'||typeof file.content!=='string'||file.content.length>16000)throw Error('Invalid calendar export');
   const url=URL.createObjectURL(new Blob([file.content],{type:'text/calendar;charset=utf-8'}));
   const link=document.createElement('a');link.href=url;link.download=file.filename;
   document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
   return
  }
  if(route==='calendar'&&a==='event-participants'){await eventParticipants(b.dataset.id,b.dataset.after||null);return}
  if(route==='calendar'&&a==='confirm-withdraw-event'){const r=eventRows.find(x=>x.id===b.dataset.id);if(r&&r.registered&&r.can_signup)showDialog('Отменить запись?','<p>Место станет доступно другому участнику.</p><button class="btn" data-action="withdraw-event" data-id="'+esc(r.id)+'" data-version="'+esc(r.version)+'">Подтвердить отмену записи</button>');return}
  if(route==='calendar'&&(a==='withdraw-event'||a==='signup-event')){
   const id=b.dataset.id;
   try{await call('work/'+a,{eventId:id,version:Number(b.dataset.version)})}
   catch(e){
    if(e.status!==409)throw e;
    modal.close();eventCursor=null;await load();
    notice(e.code==='event_full'?'Свободных мест больше нет.':'Событие изменилось. Проверьте новые условия записи.');return
   }
   await load();const r=eventRows.find(x=>x.id===id);if(r)eventDetail(r);else modal.close();
   notice(a==='signup-event'?'Вы записаны':'Запись отменена');return
  }
  if(a==='direction-filter'&&route==='projects'){directionFilter=b.dataset.id||null;cursor=null;await load();return}
  if(a==='review-queue'&&route==='tasks'){reviewOnly=!reviewOnly;mineOnly=false;taskFilter=null;cursor=null;await load();return}
  if(a==='filter'){reviewOnly=false;taskFilter=b.dataset.filter||null;cursor=null;await load();return}
  if(a==='mine'){mineOnly=!mineOnly;reviewOnly=false;cursor=null;await load();return}
  if(a==='view'){if(['list','board'].includes(b.dataset.view)){taskView=b.dataset.view;render()}return}
  if(a==='first'||a==='all'||a==='next'){if(a==='all'){selected=null;selectedProject=null;}cursor=a==='next'?rows.at(-1)?.id:null;await load();return}
  if(a==='project'){selectedProject=rows.find(r=>r.id===b.dataset.id)||null;if(!selectedProject)return;route='tasks';selected=b.dataset.id;cursor=null;taskFilter=null;mineOnly=false;reviewOnly=false;await load();return}
  if(a==='detail'){
    const taskId=b.dataset.id;
    if(neonCalendarOnly&&route==='calendar'){
     const row=rows.find(r=>r.id===taskId);
     if(row)showDialog(row.title,'<p>'+esc(niceDate(row.due_at))+'</p>'+badge(row.state));
     return;
    }
    // A different session may have returned or approved this task since the list loaded.
    // Read exactly one authorized record on open; do not poll or trust the cached version.
    const page=await call('work/task-detail',{taskId});
    if(!Array.isArray(page))throw Error('Invalid task detail');
    if(!page.length){dialogTask=null;modal.close();await load();notice('Поручение больше недоступно');return}
    detail(page[0]);return;
  }
  if(a==='create'){await create();return}
  if(a==='more-projects'&&projectAfter){await projectChoices(true);return}
  if(a==='search-candidates'){const f=$('#create-task');if(f){candidateQuery=f.elements.candidateQuery.value.trim();await candidateChoices(false,true)}return}
  if(a==='remove-candidate'){const id=b.dataset.id;chosen.delete(id);chosenNames.delete(id);for(const c of modal.querySelectorAll('input[name=assignees]'))if(c.value===id)c.checked=false;renderChosen();return}
  if(a==='more-candidates'&&memberAfter){await candidateChoices(true);return}
  if(a==='results'||a==='more-results'){const row=findTask(a==='results'?b.dataset.id:resultTask);if(row)await results(row,a==='more-results');return}
  if(a==='history'||a==='more-history'){const row=findTask(a==='history'?b.dataset.id:historyTask);if(row)await history(row,a==='more-history');return}
  if(a==='transition'){
    const act=b.dataset.transition,id=b.dataset.id;
    if(act==='submit'){
      showDialog('Результат выполнения','<form class="form" id="submit-result" data-id="'+esc(id)+'"><label>Описание результата<textarea name="result" maxlength="2000"></textarea></label><p class="small">До трех HTTPS ссылок на материалы. Не добавляйте закрытые ссылки без разрешения.</p>'+[1,2,3].map(n=>'<label>Ссылка '+n+'<input class="input-full" name="links" type="url" maxlength="1000" placeholder="https://"></label>').join('')+'<button class="btn" type="submit">Отправить на проверку</button></form>');
    }else if(['return','decline'].includes(act)){
      showDialog(act==='return'?'Причина возврата':'Причина отказа','<form class="form" id="reason" data-id="'+esc(id)+'" data-transition="'+esc(act)+'"><label>Причина<textarea name="reason" required maxlength="1000"></textarea></label><button class="btn" type="submit">Подтвердить</button></form>');
    }else await mutate(id,act,null);
  }
 });
});
function finishDialog(){
 if(modal.open)return;
 const origin=modalOrigin;modalOrigin=null;dialogTask=null;
 // Preserve form data only while the dialog is open.
 modal.replaceChildren();
 if(!active()||!origin)return;
 const target=origin?.element?.isConnected&&!origin.element.disabled?origin.element:
  [...root.querySelectorAll('button')].find(b=>!b.disabled&&b.dataset.action===origin?.action&&b.dataset.id===origin?.id);
 const fallback=root.querySelector('h1');
 if(target){
  target.focus({preventScroll:true});
  const bounds=target.getBoundingClientRect(),top=$('.top').getBoundingClientRect().bottom;
  const nav=$('.mobile-nav'),bottom=getComputedStyle(nav).display==='none'?innerHeight:nav.getBoundingClientRect().top;
  if(bounds.top<top||bounds.bottom>bottom)target.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
 }else if(fallback){fallback.tabIndex=-1;fallback.focus({preventScroll:true});fallback.scrollIntoView({block:'center',behavior:'instant'})}
}
function dismissDialog(){modal.close();finishDialog()}
modal.addEventListener('cancel',e=>{e.preventDefault();if(!busy)dismissDialog()});
modal.addEventListener('close',finishDialog);
document.addEventListener('keydown',e=>{
 if(e.key==='Enter'&&e.target.matches('#create-task input[name=candidateQuery]')){
  e.preventDefault();if(!busy)$('#create-task [data-action=search-candidates]')?.click();
 }
});
document.addEventListener('submit',e=>{
 const f=e.target;if(!['create-project','create-task','reason','submit-result','create-event','create-announcement','change-event','save-event-template','set-timezone','import-timetable','reminder-preference'].includes(f.id))return;e.preventDefault();
 const data=new FormData(f),get=k=>String(data.get(k)||'').trim();
 void exclusive(async()=>{
  if(f.id==='reminder-preference'){await call('work/set-reminder-preference',{minutes:Number(get('minutes'))});await eventReminders();if(route==='home')render();return}
  if(f.id==='import-timetable'){
   if(f.dataset.preview&&f.dataset.preview!==JSON.stringify([get('group'),get('week'),get('source')])){
    f.elements.confirmed.checked=false;
    notice('Группа, неделя или источник изменились. Получите расписание заново.');return
   }
   const table=String(data.get('entries')||'');
   if(!data.get('confirmed')||!table.trim()){notice('Подтвердите полноту недели.');return}
   let result;
   try{result=await call('work/import-timetable',{group:get('group'),week:get('week'),table,confirmed:true,expectedRevision:f.dataset.revision,source:f.dataset.preview?get('source'):undefined})}
   catch(e){if(e.code==='timetable_changed'){f.elements.confirmed.checked=false;notice('Расписание уже изменилось. Получите актуальный вариант заново.');return}if(e.status!==400)throw e;notice('Расписание не распознано. Проверьте формат, группу, время и полноту недели. Расписание не изменено.');return}
   modal.close();lessonCursor=null;await load();notice('Импортировано занятий '+result.active);return;
  }
  if(f.id==='set-timezone'){const zone=get('zone')||null;if(zone&&!validZone(zone)){notice('Укажите допустимый часовой пояс');return}const result=await call('work/set-timezone',{zone});preferredZone=result.zone;weekOffset=0;dayIndex=todayIndex();cursor=null;eventCursor=null;lessonCursor=null;modal.close();await load();notice('Часовой пояс сохранен');return}
  if(f.id==='save-event-template'){await call('work/save-event-template',{templateId:f.dataset.id,kind:get('kind'),title:get('title'),description:get('description'),location:get('location'),capacity:get('capacity')?Number(get('capacity')):null,durationMinutes:Number(get('durationMinutes'))});await eventTemplates();notice('Шаблон сохранен');return}
  if(f.id==='create-announcement'){const recipients=get('audience')==='selected'?[...recipientChoices.keys()]:null;if(recipients&&!recipients.length){notice('Выберите хотя бы одного адресата');return}await call('work/create-announcement',{announcementId:f.dataset.id,title:get('title'),description:get('description'),recipients});recipientChoices.clear();cursor=null;modal.close();await load();notice('Объявление опубликовано');return}
   if(f.id==='create-event'||f.id==='change-event'){
    const start=inputDate(get('start')),end=inputDate(get('end'));
    if(!Number.isFinite(+start)||!Number.isFinite(+end)||end<=start||end-start>86400000){notice('Укажите однозначное время события в выбранном поясе, продолжительность до 24 часов');return}
    await call('work/'+f.id,{eventId:f.dataset.id,kind:f.dataset.kind||get('kind'),version:f.id==='change-event'?Number(f.dataset.version):undefined,title:get('title'),start:utc(start),end:utc(end),description:get('description'),location:get('location'),capacity:get('capacity')?Number(get('capacity')):null});
    // Select the week containing the new event, not an unrelated current week.
    weekOffset=0;const base=weekBounds().days[0];
    const civil=d=>+civilDate(d,selectedZone()).setUTCHours(0,0,0,0);
    weekOffset=Math.floor((civil(start)-+base)/604800000);
    dayIndex=(civilDate(start,selectedZone()).getUTCDay()+6)%7;cursor=null;eventCursor=null;lessonCursor=null;
    modal.close();await load();notice(f.id==='change-event'?'Изменения сохранены':'Событие опубликовано');return;
  }
  if(f.id==='submit-result'){const links=data.getAll('links').map(v=>String(v).trim()).filter(Boolean);await mutate(f.dataset.id,'submit',null,{result:get('result'),links});return}
  if(f.id==='reason'){await mutate(f.dataset.id,f.dataset.transition,get('reason'));return}
  if(get('due')&&!Number.isFinite(+inputDate(get('due')))){notice('Укажите однозначный срок в выбранном поясе');return}
  if(f.id==='create-project'){
    await call('work/create-project',{projectId:f.dataset.id||=crypto.randomUUID(),directionId:get('direction'),title:get('title'),description:get('description'),due:get('due')?utc(inputDate(get('due'))):null});route='projects';directionFilter=null;
  }else{
    const assignees=[...chosen];if(assignees.length>30){notice('Не более 30 исполнителей');return}if(!assignees.length){notice('Выберите исполнителей');return}
    const due=get('due')?utc(inputDate(get('due'))):null;
    await call('work/create-task',{taskId:f.dataset.id||=crypto.randomUUID(),projectId:get('project'),title:get('title'),description:get('description'),assignees,due});route='tasks';selected=get('project');selectedProject=projects.find(p=>p.id===selected)||null;taskFilter=null;mineOnly=false;reviewOnly=false;
  }
  modal.close();cursor=null;await load();notice('Создание подтверждено сервером');
 });
});
function showNeonLogin(message='Войдите под согласованной тестовой учетной записью.'){
 root.setAttribute('aria-busy','false');
 root.innerHTML='<section class="panel panel-pad"><h1>Вход в БРИФ</h1><p role="status">'+esc(message)+'</p><form class="form" id="neon-login"><label>Электронная почта<input class="input-full" name="email" type="email" autocomplete="username" required maxlength="254"></label><label>Пароль<input class="input-full" name="password" type="password" autocomplete="current-password" required maxlength="128"></label><button class="btn" type="submit">Войти</button></form></section>';
}
async function connectWorkspace(){
 const session=await request('auth/session');
 context=await call('access/context');
 if(session.id!==context.userId||!active())throw Object.assign(Error('Access denied'),{status:403});
 preferredZone=(await call('work/get-timezone')).zone;
 await load();$('#connection').textContent='Сервер подключен';
}
root.addEventListener('submit',async e=>{
 const f=e.target;if(!neonCalendarOnly||f.id!=='neon-login')return;
 e.preventDefault();if(busy)return;
 const data=new FormData(f);busy=true;f.querySelector('button').disabled=true;
 try{
  await request('auth/login',{email:String(data.get('email')||'').trim(),password:String(data.get('password')||'')});
  f.reset();route='home';await connectWorkspace();
 }catch{context=null;showNeonLogin('Вход или доступ не подтвержден.');}
 finally{busy=false;root.setAttribute('aria-busy','false');if(f.isConnected)f.querySelector('button').disabled=false;}
});
try {
 const config=await request('config');
 // This build has no production mode. No query parameter enables it.
 const loopbackQa=location.protocol==='https:'&&location.hostname==='127.0.0.1';
 const hostedQa=location.protocol==='https:'&&typeof config.hostedQaOrigin==='string'&&config.hostedQaOrigin===location.origin;
 if(!loopbackQa&&!hostedQa)throw Error('Not an allowed integration environment');
 neonCalendarOnly=config.environment==='neon-identity-qa'&&config.registrationEnabled===false&&config.authEngine==='neon-session-check'&&config.workBackend==='neon-qa-configured';
 if(!neonCalendarOnly&&(!loopbackQa||config.environment!=='synthetic-loopback'||config.registrationEnabled!==true))throw Error('Not a synthetic integration environment');
 orgId=config.organizationId;
 if(neonCalendarOnly){
  available.delete('projects');available.delete('tasks');
  for(const b of document.querySelectorAll('nav [data-route]'))b.disabled=!available.has(b.dataset.route);
  const account=document.querySelector('.tools a');
  account.href='/workspace/';account.textContent='Выйти';
  account.addEventListener('click',async e=>{
   e.preventDefault();if(busy)return;
   busy=true;
   try{await request('auth/logout',{});}catch{/* Server clears the cookie on provider failure. */}
   finally{location.reload();}
  });
 }
 await connectWorkspace();
} catch(e){root.setAttribute('aria-busy','false');if(neonCalendarOnly)showNeonLogin();else root.innerHTML='<p class="empty">Подключение недоступно. <a href="/registration.html">Войти</a></p>';$('#connection').textContent='Сервер недоступен';}
