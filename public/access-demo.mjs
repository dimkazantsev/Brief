// Local illustrative model only. These client-side permissions are not security controls.
export const roleRules={owner:['approve','appoint','invite','graduate'],moderator:['approve','invite'],leader:['invite'],student:['invite'],external:[]};
export const can=(role,action)=>Object.hasOwn(roleRules,role)&&roleRules[role].includes(action);
export function applyDemo(state,actor,action){if(action==='register'&&state==='new')return 'pending';if(action==='approve'&&state==='pending'&&can(actor,'approve'))return 'active';if(action==='graduate'&&state==='active'&&can(actor,'graduate'))return 'graduated';return state}
if(typeof document!=='undefined'){
 const by=id=>document.getElementById(id),actor=by('actor'),permission=by('permissions'),stateLabel=by('state'),status=by('status');let state='new';
 const actions=[['approve','Одобрять заявки'],['appoint','Назначать руководителей'],['invite','Приглашать студентов'],['graduate','Прекращать доступ после выпуска']];
 const names={new:'Не подана',pending:'Ожидает подтверждения',active:'Участник допущен',graduated:'Доступ закрыт'};
 function render(){permission.replaceChildren(...actions.map(([key,label])=>{const row=document.createElement('div');row.className='line';const strong=document.createElement('strong');strong.textContent=label;const tag=document.createElement('span');tag.className='tag';tag.textContent=can(actor.value,key)?'Разрешено':'Запрещено';row.append(strong,tag);return row}));stateLabel.textContent=names[state]}
 function run(action){const next=applyDemo(state,actor.value,action);status.textContent=next===state?'Действие недоступно для выбранной роли или состояния.':'Тестовое состояние изменено.';state=next;render()}
 actor.addEventListener('change',render);for(const action of ['register','approve','graduate'])by(action).addEventListener('click',()=>run(action));by('reset').addEventListener('click',()=>{state='new';status.textContent='Тест сброшен.';render()});render();
}
