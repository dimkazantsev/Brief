export async function startLive({config,invite,notice,stage,roles,states,helpers}){
 const {E,A,card,say,B,select,field,form,show,qr,nav:sharedNav}=helpers;
 let tab='request',context=null,memberAfter=null,inviteAfter=null,memberRows=[],inviteRows=[];
 const nav=(items,render)=>sharedNav(items,render,()=>tab,v=>{tab=v});
 async function call(path,body){const opt=body===undefined?{method:'GET'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};const r=await fetch(path,{...opt,credentials:'same-origin',cache:'no-store'});let d;try{d=await r.json()}catch{throw Error('Сервер недоступен.')}if(r.status===429)throw Error('Слишком много попыток. Попробуйте позже.');if(!r.ok&&path==='/api/auth/reset')throw Error('Не удалось изменить пароль. Проверьте код и новый пароль.');if(!r.ok)throw Error(r.status===401?'Сессия истекла. Войдите снова.':r.status===403?'Недостаточно полномочий.':'Операция не выполнена. Проверьте данные и состояние подключения.');return d}
 const rpc=(path,b={})=>call('/api/access/'+path,{...b,orgId:config.organizationId});
 async function loadContext(){context=(await rpc('context')).result;memberAfter=inviteAfter=null;memberRows=[];inviteRows=[];tab='request';await live()}
 function showRecovery() {
   const address = field('Электронная почта', 'email', {autocomplete:'email', maxLength:254});
   const back = () => B('Вернуться ко входу', auth);
   show(card('Восстановление пароля',
     E('p','Укажите адрес, который использовали при регистрации.'),
     form([address], 'Получить код', async email => {
       await call('/api/auth/recovery', {email});
       const code = field('Код из письма', 'text', {
         autocomplete:'one-time-code', inputMode:'numeric', minLength:6, maxLength:10,
       });
       const password = field('Новый пароль', 'password', {
         minLength:15, maxLength:128, autocomplete:'new-password',
       });
       show(card('Новый пароль',
         E('p','Если адрес зарегистрирован, на него придёт одноразовый код. Придумайте новый пароль от 15 символов.'),
         form([code,password], 'Сохранить пароль', async (value, next) => {
           const response = await call('/api/auth/reset', {email, code:value, password:next});
           auth();
           say(response.providerRevocationConfirmed
             ? 'Пароль изменён. Войдите заново.'
             : 'Пароль изменён. Завершение других сессий не подтверждено. Обратитесь в поддержку.');
         }), B('Запросить другой код', showRecovery), back()));
     }), back()));
 }
 function auth() {
   notice.textContent = config.environment === 'synthetic-loopback'
     ? 'Изолированная проверка. Только вымышленные профили.'
     : 'Регистрация включена на согласованном сервере.';
   const email = () => field('Электронная почта','email',{autocomplete:'email',maxLength:254});
   const signIn = form([email(),field('Пароль','password',{autocomplete:'current-password',maxLength:128})],
     'Войти', async (email, password) => {
       await call('/api/auth/login', {email,password});
       await loadContext();
       say('Вход выполнен.');
     });
   const signUp = form([email(),field('Пароль','password',{minLength:15,maxLength:128,autocomplete:'new-password'})],
     'Зарегистрироваться', async (email, password) => {
       await call('/api/auth/signup',{email,password});
       say('Проверьте почту. После подтверждения войдите. Для приглашения повторно откройте исходную ссылку.');
       auth();
     });
   show(card('Вход', signIn, B('Забыли пароль?', showRecovery)),
     card('Создать учетную запись', E('p','Используйте уникальный пароль от 15 символов.'), signUp));
 }
 async function live(){if(!context){auth();return}notice.textContent='Серверная сессия. Права определяются базой данных.';const header=card('Учетная запись',E('p',context.role?`${roles[context.role]} · ${states[context.state]}`:'Заполните профиль участника.'),B('Выйти',async()=>{await call('/api/auth/logout',{});context=null;invite=null;memberRows=[];inviteRows=[];auth()}));let panel;
 if(!context.state){const nameField=field('ФИО','text',{maxLength:150}),courseField=field('Курс','number',{min:1,max:10}),groupField=field('Учебная группа','text',{maxLength:60}),phoneField=field('Телефон','tel',{maxLength:32});courseField.i.required=groupField.i.required=false;panel=card('Заявка',E('p','Для студентов курс и группа обязательны. Для внешних участников требуется приглашение соответствующей роли.'),form([nameField,courseField,groupField,phoneField],'Отправить на одобрение',async(name,course,group,phone)=>{await rpc('register',{name,course:course?Number(course):null,group:group||null,phone,invite});invite=null;await loadContext();say('Заявка подана.')}));show(header,panel);return}
 const menu=nav([['request','Профиль'],...(context.canInvite?[['invites','Приглашения']]:[]),...(context.canModerate?[['admin','Управление']]:[])],live);
 if(tab==='request')panel=card('Статус участия',E('p',states[context.state]),B('Обновить статус',loadContext));
 if(tab==='invites'&&context.canInvite){panel=card('Приглашения');const type=select([['student','Студент'],...(context.canModerate?[['external','Внешний участник']]:[])]);panel.append(type,B('Создать QR',async()=>{const r=await rpc('invite',{role:type.value});panel.append(qr(r.link,r.qr));say('Скопируйте или покажите QR. Токен отображается только при создании.')}),B('Загрузить список',async()=>{const r=await rpc('invites',{after:inviteAfter,pageSize:40});inviteRows.push(...r.result);inviteAfter=r.result.at(-1)?.id??inviteAfter;await live()}));for(const i of inviteRows){const row=A(E('div',null,'member-row'),E('p',`${roles[i.intended_role]} · ${i.status} · ${new Date(i.expires_at).toLocaleString('ru-RU')}`));if(i.status==='active')row.append(B('Отозвать',async()=>{await rpc('revoke-invite',{inviteId:i.id});inviteRows=[];inviteAfter=null;await live();say('Список обновите после отзыва.')}));panel.append(row)}}
 if(tab==='admin'&&context.canModerate){panel=card('Участники',B('Загрузить следующую страницу',async()=>{const r=await rpc('members',{after:memberAfter,pageSize:40});memberRows.push(...r.result);memberAfter=r.result.at(-1)?.user_id??memberAfter;await live()}));for(const m of memberRows){const row=A(E('div',null,'member-row'),E('strong',m.display_name),E('p',`${roles[m.role]} · ${states[m.state]} · ${m.group_name||''}`));const act=(path,b,label)=>B(label,async()=>{if(!confirm(label+'?'))return;await rpc(path,{userId:m.user_id,...b});memberRows=[];memberAfter=null;await live();say('Изменение принято сервером. Загрузите список снова.')});if(m.state==='pending')row.append(act('approve',{},'Одобрить'));if(context.role==='owner'&&m.state==='active'){if(m.role==='student')row.append(act('appoint-moderator',{},'Назначить преподавателем'));if(['student','leader'].includes(m.role)&&context.directions?.length){const ds=select(context.directions.map(d=>[d.id,d.name]));row.append(ds,B('Назначить руководителем',async()=>{if(!confirm('Назначить руководителем выбранного направления?'))return;await rpc('appoint-leader',{userId:m.user_id,directionId:ds.value});memberRows=[];memberAfter=null;await live()}))}row.append(act('restrict',{state:'suspended'},'Ограничить доступ'),act('restrict',{state:'graduated'},'Выпуск'))}panel.append(row)}}show(header,menu,panel||card('Доступ ограничен',E('p','Выбранный раздел недоступен.')))}
 try{await call('/api/auth/session');await loadContext()}catch{try{await call('/api/auth/refresh',{});await loadContext()}catch{auth()}}
}
