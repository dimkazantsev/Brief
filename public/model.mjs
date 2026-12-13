export const directions=['УРА','Евразийская модель','Коллаба','Пресс-центр','Вече'];
export const states=['Назначена','В работе','На проверке','Выполнена','Отказ'];
export const transitions={'Назначена':['В работе','Отказ'],'В работе':['На проверке','Отказ'],'На проверке':['Выполнена','В работе'],'Выполнена':[],'Отказ':[]};
export function changeTask(task,next,reason=''){if(!transitions[task.status]?.includes(next))throw Error('Недопустимый переход');if(next==='Отказ'&&!reason.trim())throw Error('Укажите причину');return {...task,status:next,reason:next==='Отказ'?reason:task.reason};}
export function points(tasks){return tasks.filter(t=>t.status==='Выполнена').length*10;}
export function seed(){return {tasks:[{id:'t1',title:'Подготовить программу выезда',direction:'УРА',status:'Назначена'},{id:'t2',title:'Согласовать регламент дебатов',direction:'Вече',status:'В работе'},{id:'t3',title:'Проверить текст анонса',direction:'Пресс-центр',status:'На проверке'}],messages:[],announcements:[{id:'a1',title:'Открыта запись на мероприятия',read:false}],events:[{id:'e1',title:'Планирование выездов',date:'2026-12-20'}],docs:[],schools:[],decisions:[],participants:[]};}
