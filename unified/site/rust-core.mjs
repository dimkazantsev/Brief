// Minimal browser bindings. The domain decisions are made in Rust, not here.
// QA actor and role are synthetic. Never use these client values as server authorization.
const states = ['Назначена','В работе','На проверке','Выполнена','Отказ'];
const code = state => states.indexOf(state);
const MAX_U32 = 0xffffffff;

export async function loadCore() {
  const response = await fetch(new URL('./brief_core.wasm', import.meta.url), {credentials:'same-origin'});
  if (!response.ok) throw Error('Rust module HTTP '+response.status);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {});
  const core = instance.exports;
  if (typeof core.brief_abi !== 'function' || core.brief_abi() !== 1 ||
      !['brief_progress','brief_aggregate','brief_plan'].every(k=>typeof core[k]==='function')) {
    throw Error('Unsupported Rust ABI');
  }
  return core;
}

export function computeProgress(core, done, total) {
  if (![done,total].every(n=>Number.isInteger(n)&&n>=0&&n<=MAX_U32)) throw Error('Invalid progress count');
  const result=core.brief_progress(done,total);
  if (result<0) throw Error('Invalid progress ratio');
  return result;
}

export function aggregateAssignments(core, values) {
  if (!Array.isArray(values)||values.length<1||values.length>30) return null;
  const counts=[0,0,0,0,0];
  for (const value of values) {
    const i=code(value);
    if(i<0)return null;
    counts[i]++;
  }
  return states[core.brief_aggregate(...counts)] ?? null;
}

export function planTransition(core, {task,actor,action,to,reason='',manager,visible}) {
  if (!task||!Array.isArray(task.ids)||!task.performers||typeof reason!=='string'||
      task.ids.length<1||task.ids.length>30||new Set(task.ids).size!==task.ids.length||
      Object.keys(task.performers).length!==task.ids.length||
      !task.ids.every(id=>typeof id==='string'&&Object.hasOwn(task.performers,id))) return null;
  if (reason.trim().length>1000 || typeof manager!=='boolean'||typeof visible!=='boolean') return null;
  const aggregate=aggregateAssignments(core,Object.values(task.performers));
  if (!aggregate||aggregate!==task.state) return null;
  const a=action==='approve'?3:action==='return'?4:action==='self'?
    ({'В работе':0,'На проверке':1,'Отказ':2}[to]??-1):-1;
  const actorCode=task.ids.includes(actor)?code(task.performers[actor]):-1;
  const next=core.brief_plan(code(task.state),actorCode,a,Number(manager),Number(!!reason.trim()),Number(visible));
  if (!states[next]) return null;
  const performers={...task.performers};
  if(a===3||a===4) {
    for(const id of task.ids) if(code(performers[id])===2) performers[id]=states[next];
  } else {
    performers[actor]=states[next];
  }
  const state=aggregateAssignments(core,Object.values(performers));
  return state?{performers,state}:null;
}
