// Linux CI only. Each WebDriver session has its own disposable Chrome profile.
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {readFileSync, mkdirSync, existsSync} from 'node:fs';
import {join} from 'node:path';

const pages = new Map([
  ['/registration.html', 'text/html'],
  ['/registration.mjs', 'text/javascript'],
  ['/registration-live.mjs', 'text/javascript'],
  ['/style.css', 'text/css'],
  ['/registration.css', 'text/css'],
]);
const workPages = new Map([
  ['/work.html',['index.html','text/html']],
  ['/workspace/',['index.html','text/html']],
  ['/workspace/bootstrap.mjs',['bootstrap.mjs','text/javascript']],
  ['/workspace/shell.mjs',['shell.mjs','text/javascript']],
  ['/workspace/work-live.mjs',['work-live.mjs','text/javascript']],
  ['/workspace/calendar-zone.mjs',['calendar-zone.mjs','text/javascript']],
  ['/workspace/style.css',['style.css','text/css']],
  ['/bootstrap.mjs',['bootstrap.mjs','text/javascript']],
  ['/shell.mjs',['shell.mjs','text/javascript']],
  ['/work-live.mjs',['work-live.mjs','text/javascript']],
  ['/calendar-zone.mjs',['calendar-zone.mjs','text/javascript']],
]);
const headers = JSON.parse(readFileSync('public/vercel.json')).headers[0].headers;

export function localUI(listener, orgId) {
  return (req, res) => {
    if (req.method === 'GET' && req.url === '/api/config') {
      res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      res.end(JSON.stringify({organizationId: orgId, environment: 'synthetic-loopback', registrationEnabled: true}));
      return;
    }
    if (req.url.startsWith('/api/')) return listener(req, res);
    if (process.env.BRIEF_RUST_AUTH_BIN && workPages.has(req.url)) {
      const [file,type]=workPages.get(req.url);
      for (const {key,value} of JSON.parse(readFileSync('unified/vercel.json')).headers[0].headers) res.setHeader(key,value);
      res.writeHead(200,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store'});
      res.end(readFileSync('unified/site/'+file));
      return;
    }
    if (!pages.has(req.url)) return res.writeHead(404).end();
    for (const {key, value} of headers) res.setHeader(key, value);
    res.writeHead(200, {'Content-Type': pages.get(req.url) + '; charset=utf-8'});
    res.end(readFileSync('public' + req.url));
  };
}

export async function browsers({dir, origin, port, running, check}) {
  const driver = spawn('chromedriver', ['--port=' + port, '--allowed-ips=127.0.0.1'], {
    env: {PATH: process.env.PATH, HOME: join(dir, 'browser')},
    stdio: 'ignore',
  });
  running.push(driver);
  const local = 'http://127.0.0.1:' + port;
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try {
      ready = (await fetch(local + '/status', {signal: AbortSignal.timeout(1000)})).ok;
      if (ready) break;
    } catch { /* Wait for the loopback driver. */ }
    await delay(100);
  }
  check(ready, 'ChromeDriver did not start');
  async function command(path, body, label, method = 'POST') {
    const response = await fetch(local + path, {method, body: JSON.stringify(body),
      headers: {'Content-Type': 'application/json'}, signal: AbortSignal.timeout(30000)});
    const {value} = await response.json();
    check(response.ok, 'Browser step failed: ' + label + ' HTTP ' + response.status + (value?.error ? ' (' + value.error + ')' : ''));
    return value;
  }

  async function session(width) {
    const options = {args: ['--headless=new', '--disable-background-networking',
      '--no-first-run', '--window-size=' + width + ',900']};
    if (width < 700) options.mobileEmulation = {
      deviceMetrics: {width, height: 844, pixelRatio: 1, mobile: true, touch: true},
    };
    const {sessionId} = await command('/session', {capabilities: {alwaysMatch: {
      browserName: 'chrome', acceptInsecureCerts: false, 'goog:chromeOptions': options,
    }}}, 'sandboxed Chrome session');
    const base = '/session/' + sessionId;
    const run = (path, body, label) => command(base + path, body, label);
    await run('/timeouts', {implicit: 7000}, 'set timeouts');
    async function element(xpath, label) {
      const ref = await run('/element', {using: 'xpath', value: xpath}, label);
      return '/element/' + Object.values(ref)[0];
    }
    async function button(label) {
      await run(await element("//button[normalize-space(.)='" + label + "']", label) + '/click', {}, label);
    }
    async function fill(xpath, text) {
      await run(await element(xpath, 'field') + '/value', {text}, 'input');
    }
    async function workReady() {
      await element("//*[@id='work' and @aria-busy='false']",'workspace ready');
    }
    async function workNav(route) {
      const nav=width<700?'mobile-nav':'nav';
      await run(await element("//nav[contains(concat(' ',normalize-space(@class),' '),' "+nav+" ')]//button[@data-route='"+route+"']",route)+'/click',{},route);
      await workReady();
    }
    const see = label => element("//*[normalize-space(text())='" + label + "']", label);
    return {
      async login(credentials, fragment = '') {
        await run('/url', {url: origin + '/registration.html' + fragment}, 'open registration');
        await see('Вход');
        const form = "//form[.//button[normalize-space(.)='Войти']]";
        await fill(form + "//input[@type='email']", credentials.email);
        await fill(form + "//input[@type='password']", credentials.password);
        await button('Войти');
        await see('Выйти');
        const url = await command(base + '/url', undefined, 'check fragment', 'GET');
        check(url === origin + '/registration.html', 'Invitation fragment must be cleared');
      },
      async apply() {
        for (const [label, value] of [['ФИО','QA Student'], ['Курс','1'], ['Учебная группа','QA'], ['Телефон','00000']]) {
          await fill("//label[span[.='" + label + "']]/input", value);
        }
        await button('Отправить на одобрение');
        await see('Ожидает одобрения');
      },
      async approve() {
        await button('Управление');
        await button('Загрузить следующую страницу');
        await see('QA Student');
        await button('Одобрить');
        await run('/alert/accept', {}, 'manual approval');
        await see('Изменение принято сервером. Загрузите список снова.');
      },
      async reload(label) {
        await run('/refresh', {}, 'restore session');
        await see(label);
      },
      async reset(email, nextPassword, receiveCode) {
        await run('/url', {url: origin + '/registration.html'}, 'open password recovery');
        await button('Забыли пароль?');
        await fill("//input[@type='email']", email);
        await button('Получить код');
        await see('Новый пароль');
        const code = await receiveCode();
        await fill("//input[@autocomplete='one-time-code']", code);
        await fill("//input[@autocomplete='new-password']", nextPassword);
        await button('Сохранить пароль');
        await see('Пароль изменён. Войдите заново.');
        return code;
      },
      async openWork(heading) {
        await run('/url',{url:origin+'/workspace/'},'open connected work');
        await see('Сервер подключен');
        await see('Мой день');
        const isolated=await run('/execute/sync',{script:"return !document.querySelector('.labbar').getBoundingClientRect().height && !performance.getEntriesByType('resource').some(x=>x.name.endsWith('/app.mjs')) && localStorage.getItem('brief-unified-demo-v1')===null && document.querySelectorAll('nav button[data-route=chats]:disabled').length===2;",args:[]},'no demo data or inactive modules');
        check(isolated,'Demo/runtime separation');
        await workNav(heading==='Мой день'?'home':heading==='Поручения'?'tasks':'projects');
        await see(heading);
        check(await run('/execute/sync',{script:'return document.documentElement.scrollWidth <= innerWidth + 1',args:[]},'work width'),'Work overflow');
      },
      async workCreateProject(title) {
        await button('Новый проект');
        await fill("//form[@id='create-project']//input[@name='title']",title);
        await fill("//form[@id='create-project']//textarea[@name='description']",'QA UI description');
        await button('Создать проект');
        await see(title);
        await see('QA UI description');
        await element("//button[contains(@class,'project-card')][.//h3[.='"+title+"']]//*[@role='progressbar' and @aria-valuenow='0']",'new project progress');
      },
      async workCreateTask(title,studentId) {
        await workNav('tasks');
        await button('Новое поручение');
        await fill("//form[@id='create-task']//input[@name='title']",title);
        await run(await element("//form[@id='create-task']//select[@name='project']/option[normalize-space(.)='QA UI Project']",'project choice')+'/click',{},'project choice');
        await workReady();
        await fill("//form[@id='create-task']//input[@name='candidateQuery']",'qa student');
        await button('Найти участников');
        await workReady();
        await run(await element("//form[@id='create-task']//input[@name='assignees' and @value='"+studentId+"']",'performer choice')+'/click',{},'performer choice');
        await see('Выбрано 1 из 30');
        const search=await element("//form[@id='create-task']//input[@name='candidateQuery']",'candidate search');
        await run(search+'/clear',{},'clear search');
        await fill("//form[@id='create-task']//input[@name='candidateQuery']",'not-a-synthetic-person');
        await button('Найти участников');
        await workReady();
        await see('Нет доступных участников.');
        await see('Выбрано 1 из 30');
        await element("//div[@id='chosen-candidates']//button[@data-id='"+studentId+"']",'selection retained across searches');
        await button('Назначить');
        await workReady();
        await see(title);
      },
      async workCalendar(title) {
        await run('/goog/cdp/execute',{cmd:'Emulation.setTimezoneOverride',params:{timezoneId:'UTC'}},'calendar timezone');
        await workNav('calendar');
        await see('Календарь');
        await workReady();
        const day=await run('/execute/sync',{script:"return (new Date().getDay()+6)%7",args:[]},'calendar day');
        const selector="//div[contains(@class,'mobile-days')]//button[@data-day='"+day+"']";
        await run(await element(selector,'calendar today')+'/click',{},'calendar today');
        await workReady();
        await element("//div[contains(@class,'week-mobile')]//button[@data-action='detail'][.//strong[.='"+title+"']]",'personal deadline');
        check(await run('/execute/sync',{script:'return document.documentElement.scrollWidth<=innerWidth+1',args:[]},'calendar width'),'Calendar overflow');
        await workNav('tasks');
      },
      async workSignupExport(id,title,start) {
        await workNav('calendar');
        const dayInfo=await run('/execute/sync',{script:"const d=new Date(arguments[0]),n=new Date();const monday=x=>{const a=new Date(x);a.setHours(0,0,0,0);a.setDate(a.getDate()-(a.getDay()+6)%7);return +a};return {day:(d.getDay()+6)%7,next:monday(d)>monday(n)}",args:[start]},'event calendar day');
        if(dayInfo.next){
          await run(await element("//button[@data-action='week' and @data-offset='1']",'next week')+'/click',{},'next week');
          await workReady();
        }
        await run(await element("//div[contains(@class,'mobile-days')]//button[@data-day='"+dayInfo.day+"']",'event date')+'/click',{},'event date');
        await workReady();
        const target=await element("//div[contains(@class,'week-mobile')]//button[@data-action='event-detail' and @data-id='"+id+"']",'signup card');
        await run('/execute/sync',{script:"[...document.querySelectorAll('.week-mobile button[data-action=event-detail]')].find(b=>b.dataset.id===arguments[0]).scrollIntoView({block:'center',inline:'nearest'})",args:[id]},'center signup card');
        await run(target+'/click',{},'open signup card');
        await workReady();
        await button('Записаться');
        await workReady();
        await see('Вы записаны');
        const downloadDir=join(dir,'calendar-download');
        mkdirSync(downloadDir,{recursive:true});
        await run('/goog/cdp/execute',{cmd:'Browser.setDownloadBehavior',params:{behavior:'allow',downloadPath:downloadDir}},'calendar download location');
        await button('В личный календарь (.ics)');
        await workReady();
        const file=join(downloadDir,'brief-event.ics');
        for(let i=0;i<50&&!existsSync(file);i++)await delay(100);
        check(existsSync(file),'Calendar download missing');
        const content=readFileSync(file,'utf8');
        check(content.includes('BEGIN:VCALENDAR\r\n')&&content.includes('SUMMARY:'+title+'\r\n')&&content.includes('DTSTART:'+start.replace(/[-:]/g,'')+'\r\n')&&content.includes('TRIGGER:-PT60M\r\n')&&!content.includes('ATTENDEE:'),'Downloaded calendar bytes');
        await button('Отменить запись');
        await workReady();
        await button('Подтвердить отмену записи');
        await workReady();
        await button('Записаться');
        await workReady();
        await see('Вы записаны');
        await button('Закрыть');
        await workReady();
        console.log('PASS browser versioned signup, actual ICS download, withdrawal and re-registration');
      },
      async workReminder(title,id) {
        await workNav('home');
        await see(title);
        const entry=await element("//*[@id='work']//button[@data-action='event-reminders']",'reminders entry');
        await run('/execute/sync',{script:"document.querySelector('#work button[data-action=event-reminders]').scrollIntoView({block:'center',inline:'nearest'})",args:[]},'center reminder entry');
        await run(entry+'/click',{},'open reminders');
        await workReady();
        await element("//dialog[@open]//strong[.='"+title+"']",'due reminder');
        const ack=await element("//dialog[@open]//button[@data-action='ack-reminder' and @data-id='"+id+"']",'reminder receipt');
        await run(ack+'/click',{},'acknowledge reminder');
        await workReady();
        check(await run('/execute/sync',{script:"return ![...document.querySelectorAll('dialog [data-action=ack-reminder]')].some(b=>b.dataset.id===arguments[0])",args:[id]},'reminder removed'),'Reminder still present');
        await button('Закрыть');
        await workReady();
      },
      async workEvent(title) {
        await workNav('calendar');
        await workReady();
        const day=await run('/execute/sync',{script:"return (new Date().getDay()+6)%7",args:[]},'event day');
        await run(await element("//div[contains(@class,'mobile-days')]//button[@data-day='"+day+"']",'event day')+'/click',{},'event day');
        await workReady();
        await run(await element("//div[contains(@class,'week-mobile')]//button[@data-action='event-detail'][.//strong[.='"+title+"']]",'consultation')+'/click',{},'consultation');
        await see('Объявление создано');
        await see('QA event details');
        await button('Закрыть');
        await workNav('tasks');
      },
      async workAnnouncement(title) {
        await workNav('home');
        await workReady();
        const entry=await element("//*[@id='work']//button[@data-route='announcements' and not(@disabled)]",'announcement entry');
        await run('/execute/sync',{script:"document.querySelector('#work button[data-route=announcements]').scrollIntoView({block:'center',inline:'nearest'});",args:[]},'center announcement entry above fixed mobile navigation');
        await run(entry+'/click',{},'open announcements');
        await workReady();
        await run(await element("//button[@data-action='announcement-detail'][.//strong[.='"+title+"']]",'announcement')+'/click',{},'announcement');
        await see('QA notice body');
        await button('Ознакомился');
        await workReady();
        await see('Ознакомление подтверждено');
        await button('Закрыть');
        check(await run('/execute/sync',{script:'return document.documentElement.scrollWidth <= innerWidth+1',args:[]},'announcement width'),'Announcement overflow');
        await workNav('tasks');
      },
      async workCalendarGeometry() {
        for(const route of ['calendar','announcements']){
          if(route==='calendar')await workNav('calendar');
          else {
            await workNav('home');
            const entry=await element("//*[@id='work']//button[@data-route='announcements']",'announcements entry');
            await run('/execute/sync',{script:"document.querySelector('#work button[data-route=announcements]').scrollIntoView({block:'center',inline:'nearest'})",args:[]},'center announcements');
            await run(entry+'/click',{},'open announcements');
            await workReady();
          }
          try{
            for(const w of [320,393,768,1024,1440]){
              await run('/goog/cdp/execute',{cmd:'Emulation.setDeviceMetricsOverride',params:{width:w,height:900,deviceScaleFactor:1,mobile:false}},'calendar viewport '+w);
              const dimensions=await run('/execute/sync',{script:"const r=document.querySelector('#work');return {width:innerWidth,scroll:document.documentElement.scrollWidth,root:r.scrollWidth,client:r.clientWidth}",args:[]},'calendar geometry '+route+' '+w);
              check(dimensions.width===w&&dimensions.scroll<=w+1&&dimensions.root<=dimensions.client+1,'Calendar geometry '+route+' '+w+' '+JSON.stringify(dimensions));
              if(w===393||w===1440){
                await run('/execute/sync',{script:"scrollTo(0,0)",args:[]},'calendar screenshot top');
                const shot=await run('/goog/cdp/execute',{cmd:'Page.captureScreenshot',params:{format:'jpeg',quality:65,fromSurface:true}},'calendar visual evidence');
                check(typeof shot.data==='string'&&shot.data.length>0&&shot.data.length<300000,'Invalid QA screenshot');
                const parts=shot.data.match(/.{1,8000}/g);
                for(let i=0;i<parts.length;i++)console.log('BRIEF_QA_IMAGE '+route+'-'+w+' '+i+'/'+parts.length+' '+parts[i]);
              }
            }
          }finally{
            await run('/goog/cdp/execute',{cmd:'Emulation.clearDeviceMetricsOverride',params:{}},'restore viewport');
          }
        }
        await workNav('tasks');
        console.log('PASS connected calendar and announcements geometry at 320, 393, 768, 1024, 1440');
      },
      async workCalendarRecovery(){
        await workNav('tasks');
        await run('/goog/cdp/execute',{cmd:'Network.enable',params:{}},'enable calendar network test');
        await run('/goog/cdp/execute',{cmd:'Network.setBlockedURLs',params:{urls:['*/api/work/events']}},'block calendar events read');
        try{
          await workNav('calendar');
          await see('Не удалось загрузить данные. Повторите загрузку.');
          check(await run('/execute/sync',{script:"return !document.querySelector('#work [data-action=event-detail],#work [data-action=detail]')",args:[]},'calendar no stale cards'),'Stale cards after calendar read failure');
        }finally{
          await run('/goog/cdp/execute',{cmd:'Network.setBlockedURLs',params:{urls:[]}},'restore calendar network');
        }
        await button('Повторить загрузку');
        await workReady();
        await element("//*[@id='work']//*[contains(@class,'calendar-layout')]",'restored calendar');
        await workNav('tasks');
        console.log('PASS calendar read failure and retry');
      },
      async workFilterBoard(title) {
        await run(await element("//button[@data-action='filter' and @data-filter='done']",'completed filter')+'/click',{},'completed filter');
        await element("//button[@data-action='filter' and @data-filter='done' and @aria-pressed='true']",'completed selected');
        check(await run('/execute/sync',{script:"return !Array.from(document.querySelectorAll('#work .task-open')).some(b=>b.textContent===arguments[0]);",args:[title]},'filtered out assigned task'),'Wrong task in done filter');
        await run(await element("//button[@data-action='filter' and @data-filter='assigned']",'assigned filter')+'/click',{},'assigned filter');
        await workReady();
        await element("//*[@id='work']//button[@data-action='filter' and @data-filter='assigned' and @aria-pressed='true' and not(@disabled)]",'assigned selected');
        await see(title);
        await run(await element("//button[@data-action='view' and @data-view='board']",'board')+'/click',{},'board');
        await element("//section[@data-column='assigned']//button[.//strong[.='"+title+"']]",'assigned card');
        check(await run('/execute/sync',{script:'return document.documentElement.scrollWidth <= innerWidth+1',args:[]},'board width'),'Board overflow');
        await run(await element("//button[@data-action='view' and @data-view='list']",'list')+'/click',{},'list');
        await run(await element("//button[@data-action='filter' and @data-filter='']",'all filter')+'/click',{},'all filter');
        await workReady();
        await element("//*[@id='work']//button[@data-action='filter' and @data-filter='' and @aria-pressed='true' and not(@disabled)]",'all selected');
        await see(title);
      },
      async workProjectContext(title) {
        await workNav('projects');
        const direction=await run('/execute/sync',{script:"return [...document.querySelectorAll('#work .project-card')].find(b=>b.querySelector('h3').textContent===arguments[0])?.querySelector('.project-head small').textContent",args:[title]},'project direction');
        check(typeof direction==='string'&&direction.length>0,'Project direction missing');
        await run(await element("//button[@data-action='direction-filter' and normalize-space(.)='"+direction+"']",'project direction filter')+'/click',{},'direction filter');
        await workReady();
        check(await run('/execute/sync',{script:"return [...document.querySelectorAll('#work .project-card .project-head small')].every(x=>x.textContent===arguments[0]);",args:[direction]},'scoped project cards'),'Wrong direction');
        await run(await element("//button[contains(@class,'project-card')][.//h3[.='"+title+"']]",'filtered project')+'/click',{},'open project context');
        await workReady();
        await element("//*[@id='work']//div[contains(@class,'page-head')]//p[.='"+title+"']",'project context title');
        await button('Все проекты');
        await workReady();
      },
      async workMyTasks() {
        await workNav('home');
        const entry=await element("//*[@id='work']//button[@data-mine='true' and normalize-space(.)='Мои задачи']",'personal tasks');
        await run('/execute/sync',{script:"document.querySelector('#work button[data-mine=true]').scrollIntoView({block:'center'});",args:[]},'center personal tasks');
        await run(entry+'/click',{},'personal tasks');
        await workReady();
        await element("//button[@data-action='mine' and @aria-pressed='true']",'personal filter active');
      },
      async workGeometry() {
        for(const route of ['projects','tasks']){
          await workNav(route);
          for(const w of [320,393,768,1024,1440]){
            await run('/goog/cdp/execute',{cmd:'Emulation.setDeviceMetricsOverride',params:{width:w,height:900,deviceScaleFactor:1,mobile:false}},'viewport '+w);
            const dimensions=await run('/execute/sync',{script:"return {width:innerWidth,scroll:document.documentElement.scrollWidth,root:document.querySelector('#work').scrollWidth,client:document.querySelector('#work').clientWidth}",args:[]},'work geometry '+route+' '+w);
            check(dimensions.width===w&&dimensions.scroll<=w+1&&dimensions.root<=dimensions.client+1,'Work geometry '+route+' '+w+' '+JSON.stringify(dimensions));
            if(route==='tasks'){
              const layout=await run('/execute/sync',{script:"const rows=[...document.querySelectorAll('#work .work-task-row')]; const overlap=(a,b)=>a.left<b.right-1&&a.right>b.left+1&&a.top<b.bottom-1&&a.bottom>b.top+1; return {count:rows.length,noticeHidden:document.querySelector('#notice').hidden,valid:rows.every(r=>{const a=r.querySelector('.task-open'),b=r.querySelector('.work-task-due'),c=r.querySelector('.pill');const boxes=[a,b,c].map(x=>x.getBoundingClientRect());return boxes[0].height>=44&&!overlap(boxes[0],boxes[1])&&!overlap(boxes[0],boxes[2])&&!overlap(boxes[1],boxes[2])&&[a,b,c].every(x=>x.scrollWidth<=x.clientWidth+1)})}",args:[]},'task row collision '+w);
              check(layout.count>0&&layout.valid&&layout.noticeHidden,'Task row/notice regression '+w+' '+JSON.stringify(layout));
            }
            // This browser has only disposable synthetic accounts and records.
            // Capture the actual connected surface, never registration, secrets or real data.
            if((route==='projects'&&w===1440)||(route==='tasks'&&w===393)){
              const shot=await run('/goog/cdp/execute',{cmd:'Page.captureScreenshot',params:{format:'jpeg',quality:65,fromSurface:true}},'connected visual evidence '+route+' '+w);
              check(typeof shot.data==='string'&&shot.data.length>0&&shot.data.length<300000,'Invalid QA screenshot');
              const parts=shot.data.match(/.{1,8000}/g);
              for(let i=0;i<parts.length;i++)console.log('BRIEF_QA_IMAGE '+route+'-'+w+' '+i+'/'+parts.length+' '+parts[i]);
            }
          }
          await run('/goog/cdp/execute',{cmd:'Emulation.clearDeviceMetricsOverride',params:{}},'restore viewport');
        }
        console.log('PASS connected project/task geometry and task row collision checks at 320, 393, 768, 1024, 1440');
      },
      async workLoadRecovery() {
        await workNav('tasks');
        await run('/goog/cdp/execute',{cmd:'Network.enable',params:{}},'enable network test');
        await run('/goog/cdp/execute',{cmd:'Network.setBlockedURLs',params:{urls:['*/api/work/projects']}},'block project read');
        try{
          await workNav('projects');
          await see('Не удалось загрузить данные. Повторите загрузку.');
          check(await run('/execute/sync',{script:"return !document.querySelector('#work [data-action=detail],#work [data-action=project]')",args:[]},'no stale task actions'),'Stale task actions after failed navigation');
        }finally{
          await run('/goog/cdp/execute',{cmd:'Network.setBlockedURLs',params:{urls:[]}},'restore network');
        }
        await button('Повторить загрузку');
        await workReady();
        await see('QA UI Project');
        console.log('PASS failed project read hides stale task rows and retry recovers');
      },
      async workKeyboardDetail(title) {
        await workReady();
        const xpath="//*[@id='work']//button[@data-action='detail' and normalize-space(.)='"+title+"']";
        const target=await element(xpath,'keyboard task');
        await run('/execute/sync',{script:"[...document.querySelectorAll('#work button[data-action=detail]')].find(x=>x.textContent.trim()===arguments[0]).focus()",args:[title]},'focus task');
        await run(target+'/value',{text:'\uE007'},'keyboard Enter');
        await workReady();
        await element("//dialog[@open]//h2[@id='modal-title' and normalize-space(.)='"+title+"']",'keyboard opened task');
        check(await run('/execute/sync',{script:"return document.activeElement.id==='modal-title'",args:[]},'dialog focus'),'Dialog heading not focused');
        const heading=await element("//dialog[@open]//h2[@id='modal-title']",'heading');
        await run(heading+'/value',{text:'\uE00C'},'keyboard Escape');
        let restored=false;
        for(let attempt=0;attempt<20;attempt++){
          restored=await run('/execute/sync',{script:"return !document.querySelector('dialog').open&&document.activeElement.matches('#work button[data-action=detail]')&&document.activeElement.textContent.trim()===arguments[0]",args:[title]},'restored focus');
          if(restored)break;
          await delay(50);
        }
        check(restored,'Focus not restored after Escape');
        const visible=await run('/execute/sync',{script:"const t=document.activeElement,r=t.getBoundingClientRect(),h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return !!h&&(h===t||t.contains(h))",args:[]},'restored focus hit target');
        check(visible,'Restored focus obscured by fixed interface');
        console.log('PASS task keyboard open, dialog focus and Escape return');
      },
      async workReviewQueue(title) {
        await workNav('tasks');
        await button('На согласование');
        await workReady();
        await element("//button[@data-action='review-queue' and @aria-pressed='true']",'review queue selected');
        await see(title);
      },
      async workAction(title,action,state) {
        await workReady();
        const target=await element("//*[@id='work' and @aria-busy='false']//button[@data-action='detail' and not(@disabled) and normalize-space(.)='"+title+"']",'ready task '+title);
        // WebDriver must click a real visible target, not a fixed navigation overlay.
        const hit=await run('/execute/sync',{script:"const t=[...document.querySelectorAll('#work button[data-action=detail]')].find(b=>b.textContent.trim()===arguments[0]);t.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});const r=t.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,h=document.elementFromPoint(x,y);return {ok:!!h&&(h===t||t.contains(h)),hit:h?.tagName,cls:h?.className,y};",args:[title]},'visible task click target');
        check(hit.ok,'Task obscured after scroll '+JSON.stringify(hit));
        await run(target+'/click',{},'open task');
        await element("//dialog[@open]//h2[@id='modal-title' and normalize-space(.)='"+title+"']",'task dialog open');
        await workReady();
        await run(await element("//dialog[@open]//button[@data-action='transition' and not(@disabled) and normalize-space(.)='"+action+"']",action)+'/click',{},action);
        if(action==='На проверку'){
          await fill("//form[@id='submit-result']//textarea[@name='result']",'QA UI result');
          await fill("//form[@id='submit-result']//input[@name='links'][1]",'https://example.invalid/ui');
          await button('Отправить на проверку');
        }
        if(action==='Вернуть'){
          await fill("//form[@id='reason']//textarea[@name='reason']",'QA UI revision');
          await button('Подтвердить');
        }
        await workReady();
        await element("//dialog[@open]//span[@data-status='"+state+"']",'updated task state');
        if(action==='Вернуть'){
          await button('История');
          await workReady();
          await see('QA UI revision');
        }
        if(action==='Одобрить'){
          await button('Результаты');
          await workReady();
          await see('QA UI result');
          await element("//dialog[@open]//a[@href='https://example.invalid/ui' and @rel='noopener noreferrer']",'external result link');
          await button('История');
          await workReady();
          await see('Результат одобрен');
          await see('Поручение создано');
        }
        await button('Закрыть');
        await workReady();
      },
      async returnRegistration() {
        await run('/url',{url:origin+'/registration.html'},'restore registration');
        await see('Выйти');
      },
      async logout(close = true) {
        await button('Выйти');
        await see('Вход');
        if (close) await command(base, undefined, 'close profile', 'DELETE');
      },
    };
  }
  return {owner: await session(1440), student: await session(390)};
}
