import {directions,transitions,changeTask,points,seed} from './model.mjs';
const tabs=['Главная','Задачи','Чаты','Проекты','Календарь','Школы','Документы','Объявления','Консультации','Сообщество','Аналитика','Управление'];
const key='brief-demo-v1';let db;try{db=JSON.parse(localStorage.getItem(key))||seed()}catch{db=seed()}let tab='Главная',dir='Все',channel='Общий';
const app=document.querySelector('#app'),nav=document.querySelector('#nav');const el=(tag,txt,cls)=>{let x=document.createElement(tag);if(txt!==undefined)x.textContent=txt;if(cls)x.className=cls;return x};const add=(parent,...children)=>{parent.append(...children);return parent};const button=(txt,fn,cls)=>{let b=el('button',txt,cls);b.type='button';b.onclick=fn;return b};const input=(placeholder,type='text')=>{let i=el('input');i.placeholder=placeholder;i.type=type;i.required=true;return i};const select=values=>{let s=el('select');for(const v of values){let o=el('option',v);o.value=v;s.append(o)}return s};const save=()=>{localStorage.setItem(key,JSON.stringify(db));render()};const id=()=>crypto.randomUUID();const card=(title,...nodes)=>add(el('div',undefined,'card'),el('h2',title),...nodes);const line=(title,...nodes)=>add(el('div',undefined,'line'),el('strong',title),...nodes);const tag=t=>el('span',t,'tag');const grid=(...nodes)=>add(el('div',undefined,'grid'),...nodes);const hint=t=>el('p',t);const form=(fields,label,fn)=>{let f=el('form',undefined,'form');f.append(...fields);let b=el('button',label,'primary');b.type='submit';f.append(b);f.onsubmit=e=>{e.preventDefault();fn(...fields.map(x=>x.value.trim()))};return f};const head=(title,desc)=>add(app,el('h1',title),hint(desc));const metric=(title,n)=>card(title,el('div',String(n),'number'));function go(t){tab=t;render()}

// Each section keeps the same name and native button behaviour with or without icons.
const symbols = [
  'M3 10 12 3l9 7v11h-7v-7h-4v7H3z',
  'M4 4h16v16H4z M8 12l3 3 6-7',
  'M4 4h16v13H9l-5 4z M8 9h8m-8 4h5',
  'M3 5h7l2 3h9v12H3z',
  'M3 6h18v15H3z M7 3v6m10-6v6M3 11h18',
  'M2 9l10-5 10 5-10 5z M6 12v5l6 3 6-3v-5m4-3v8',
  'M5 3h9l5 5v13H5z M14 3v6h5M9 13h6m-6 4h4',
  'M3 10h5l11-6v16L8 14H3z M7 15l2 6h3l-2-5',
  'M3 12a9 9 0 1 1 18 0 9 9 0 1 1-18 0 M12 7v5l4 2',
  'M4 20v-1a6 6 0 0 1 12 0v1M6 7a4 4 0 1 1 8 0 4 4 0 1 1-8 0M18 5a4 4 0 0 1 0 7m0 2q4 1 4 6',
  'M4 4v16h17 M8 16v-4m5 4V6m5 10V9',
  'M3 7h3m5 0h10M3 17h10m5 0h3M6 5h5v4H6z M13 15h5v4h-5z'
];

function navButton(name, index) {
  const item = button(name, () => go(name));
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', symbols[index]);
  svg.append(path);
  item.prepend(svg);
  return item;
}

const sectionButtons = new Map(tabs.map((name, index) => [name, navButton(name, index)]));
const primary = ['Главная', 'Чаты', 'Задачи', 'Календарь', 'Проекты'];
const mobile = matchMedia('(max-width: 700px)');
const menu = document.querySelector('#sections');
const more = document.querySelector('#more-nav');
document.querySelector('#open-menu').onclick = () => menu.showModal();
document.querySelector('#close-menu').onclick = () => menu.close();
function arrangeNavigation() {
  if (menu.open) menu.close();
  const names = mobile.matches ? primary : tabs;
  nav.replaceChildren(...names.map(name => sectionButtons.get(name)));
  more.replaceChildren(...tabs.filter(name => !names.includes(name)).map(name => sectionButtons.get(name)));
}
mobile.addEventListener('change', arrangeNavigation);
arrangeNavigation();

function projectProgress(tasks){const p=tasks.length?Math.round(tasks.filter(t=>t.status==='Выполнена').length/tasks.length*100):0;const progress=el('progress');progress.max=100;progress.value=p;progress.setAttribute('aria-label','Выполнено '+p+' процентов');return add(el('div',undefined,'project-progress'),progress,el('span',p+'%'));}

function home() {
  const open = db.tasks.filter(t => t.status !== 'Выполнена' && t.status !== 'Отказ');
  const unread = db.announcements.filter(a => !a.read);
  const hero = el('div', undefined, 'hero');
  const copy = add(el('div'), el('h1', 'Мой БРИФ'),
    el('p', 'Проекты, встречи и поручения университета.'),
    button('К задачам', () => go('Задачи'), 'primary'));
  hero.append(copy);

  const taskList = card('Мои задачи');
  for (const task of open.slice(0, 3)) {
    const row = button('', () => go('Задачи'), 'overview-row');
    row.append(add(el('span'), el('strong', task.title), el('small', task.direction)), tag(task.status));
    taskList.append(row);
  }
  if (!open.length) taskList.append(hint('Все поручения закрыты.'));
  taskList.append(button('Все задачи →', () => go('Задачи'), 'text-action'));

  const schedule = card('События и объявления');
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const event = db.events.reduce((next, entry) =>
    entry.date >= today && (!next || entry.date < next.date) ? entry : next, null);
  function shortcut(label, title, section) {
    const row = button('', () => go(section), 'overview-row');
    row.append(add(el('span'), el('small', label), el('strong', title)), el('span', '→'));
    schedule.append(row);
  }
  if (event) shortcut(event.date.split('-').reverse().join('.'), event.title, 'Календарь');
  else schedule.append(hint('Предстоящих событий нет.'));
  if (unread.length) shortcut('Объявления', unread.at(-1).title, 'Объявления');
  else schedule.append(hint('Новых объявлений нет.'));

  const groups = add(el('div', undefined, 'directions'), ...directions.map(name =>
    button(name, () => { dir = name; go('Проекты'); })));
  app.append(hero, grid(metric('Активные задачи', open.length), metric('Направления', directions.length),
    metric('Баллы демо', points(db.tasks)), metric('Новые объявления', unread.length)),
    add(el('div', undefined, 'overview'), taskList, schedule), card('Мои направления', groups));
}

function render(){
  if (menu.open) menu.close();
  for (const [name, item] of sectionButtons) {
    const selected = name === tab;
    item.classList.toggle('active', selected);
    if (selected) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  app.replaceChildren();app.classList.remove('chat-panel');
  document.querySelector('#crumb').textContent = 'БРИФ / ' + tab;
  const network = document.querySelector('#network');
  network.textContent = navigator.onLine ? 'В сети' : 'Офлайн';
  network.classList.toggle('offline', !navigator.onLine);
  if (tab === 'Главная') home();
if(tab==='Задачи'){head('Задачи','Демонстрация жизненного цикла поручений');let title=input('Название задачи'),d=select(directions);app.append(form([title,d],'Добавить',(title,d)=>{if(!title)return;db.tasks.push({id:id(),title,direction:d,status:'Назначена'});save()}));for(const t of db.tasks){app.append(card(t.title,tag(t.direction+' · '+t.status),add(el('div',undefined,'form'),...(transitions[t.status]||[]).map(s=>button(s,()=>{let reason=s==='Отказ'?prompt('Причина отказа')||'':'';try{Object.assign(t,changeTask(t,s,reason));save()}catch(e){alert(e.message)}}))),...(t.reason?[hint(t.reason)]:[])));}}
if(tab==='Чаты'){app.classList.add('chat-panel');head('Чаты','Локальные демонстрационные сообщения, без отправки другим пользователям');let s=select(['Общий',...directions]);s.value=channel;s.onchange=()=>{channel=s.value;render()};app.append(s,card(channel,...db.messages.filter(m=>m.channel===channel).map(m=>line(m.text,el('span',m.time,'muted'))),form([input('Сообщение')],'Отправить',text=>{if(text){db.messages.push({channel,text,time:new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})});save()}})));}
if(tab==='Проекты'){head('Направления','Равноправные рабочие пространства');let s=select(['Все',...directions]);s.value=dir;s.onchange=()=>{dir=s.value;render()};app.append(s,grid(...directions.filter(d=>dir==='Все'||d===dir).map(d=>card(d,tag('Рабочее пространство'),hint('Задач: '+db.tasks.filter(t=>t.direction===d).length),projectProgress(db.tasks.filter(t=>t.direction===d)),button('Чат',()=>{channel=d;go('Чаты')})))));}
if(tab==='Календарь'||tab==='Консультации'){head(tab,'События и консультации. Только демоданные.');let type=tab==='Консультации'?'consultation':'event';app.append(form([input('Название'),input('Дата','date')],'Добавить',(title,date)=>{db.events.push({id:id(),title,date,type});if(type==='consultation')db.announcements.push({id:id(),title:'Консультация: '+title+' '+date,read:false});save()}),card('Расписание',...db.events.filter(e=>type==='consultation'?e.type===type:true).map(e=>line(e.title,tag(e.date)))));}
if(tab==='Школы'){head('Школы Алтайского края','Реестр пока не импортирован. Доступен тестовый сценарий записи.');app.append(form([input('Условное название школы'),input('Район')],'Добавить демозапись',(title,district)=>{db.schools.push({id:id(),title,district,joined:false});save()}),card('Реестр',...db.schools.map(s=>line(s.title+' · '+s.district,button(s.joined?'Отменить запись':'Записаться',()=>{s.joined=!s.joined;save()})))));}
if(tab==='Документы'){head('Документы','Ссылки на внешние документы и локальные согласования. Google OAuth не подключен.');app.append(form([input('Название'),input('URL','url')],'Добавить ссылку',(title,url)=>{let u;try{u=new URL(url)}catch{return}if(u.protocol!=='https:')return alert('Требуется HTTPS');db.docs.push({id:id(),title,url,status:'Черновик'});save()}),card('Документы',...db.docs.map(d=>{let a=el('a','Открыть');a.href=d.url;a.target='_blank';a.rel='noopener noreferrer';return line(d.title,a,tag(d.status),button(d.status==='Черновик'?'На согласование':'Одобрить',()=>{d.status=d.status==='Черновик'?'На согласовании':'Одобрено';save()}))})));}
if(tab==='Объявления'){head('Объявления','Подтверждение ознакомления');app.append(form([input('Текст объявления')],'Создать',title=>{db.announcements.push({id:id(),title,read:false});save()}),card('Лента',...db.announcements.map(a=>line(a.title,button(a.read?'Прочитано':'Ознакомился',()=>{a.read=true;save()})))));}
if(tab==='Сообщество'){head('Сообщество','Тестовый список участников. Реальная регистрация не подключена.');app.append(form([input('Псевдоним')],'Добавить демо',name=>{db.participants.push({id:id(),name,status:'Ожидает'});save()}),card('Заявки',...db.participants.map(p=>line(p.name,tag(p.status),button('Одобрить',()=>{p.status='Одобрен';save()})))));}
if(tab==='Аналитика'){head('Аналитика','Расчет только по локальным демоданным');app.append(grid(metric('Задачи',db.tasks.length),metric('Выполнено',db.tasks.filter(t=>t.status==='Выполнена').length),metric('Баллы демо',points(db.tasks)),metric('События',db.events.length)),card('Портфолио',...db.tasks.filter(t=>t.status==='Выполнена').map(t=>line(t.title,tag(t.direction))),button('Экспорт демоотчета',()=>{let a=el('a');let u=URL.createObjectURL(new Blob([JSON.stringify({tasks:db.tasks,points:points(db.tasks)},null,2)],{type:'application/json'}));a.href=u;a.download='brief-demo-report.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)})));}
if(tab==='Управление'){head('Управление','Интеграции и роли требуют серверного подключения');app.append(grid(...['Регистрация и QR','Google Workspace','Telegram','ВКонтакте','Расписание АлтГУ','ИИ','Сервер и резервные копии','Роли и выборы'].map(x=>card(x,tag('Не подключено')))));}}
document.querySelector('#reset').onclick=()=>{if(confirm('Удалить локальные демоданные?')){db=seed();save()}};window.addEventListener('online',render);window.addEventListener('offline',render);if('serviceWorker'in navigator)navigator.serviceWorker.register('./sw.js').catch(()=>{});render();
