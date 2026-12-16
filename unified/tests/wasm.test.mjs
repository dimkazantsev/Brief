import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { aggregateAssignments, computeProgress, planTransition } from '../site/rust-core.mjs';
const {instance}=await WebAssembly.instantiate(await readFile(new URL('../dist/brief_core.wasm',import.meta.url)),{});
const core=instance.exports;
const states=['Назначена','В работе','На проверке','Выполнена','Отказ'];
test('real compiled WASM ABI and all progress counts through 100',()=>{
  assert.equal(core.brief_abi(),1);
  for(let total=0;total<=100;total++)for(let done=0;done<=total;done++) {
    assert.equal(computeProgress(core,done,total),total?Math.round(done*100/total):0);
  }
  assert.equal(computeProgress(core,23,40),58); // 57.5%, rounded without floating-point multiply error
  assert.throws(()=>computeProgress(core,2,1));
});
test('all ordered assignment arrays of length 1 through 4',()=>{
  function reference(a){
    if(a.every(x=>x===4))return 4;
    if(a.every(x=>x===3||x===4))return 3;
    if(a.every(x=>x===2||x===4))return 2;
    if(a.every(x=>x===0))return 0;
    return 1;
  }
  for(let n=1;n<=4;n++)for(let k=0;k<5**n;k++){
    const a=Array.from({length:n},(_,i)=>Math.floor(k/5**i)%5);
    assert.equal(aggregateAssignments(core,a.map(i=>states[i])),states[reference(a)]);
  }
  assert.equal(aggregateAssignments(core,[]),null);
  assert.equal(aggregateAssignments(core,Array(31).fill(states[0])),null);
  assert.equal(aggregateAssignments(core,['bad']),null);
});
test('multiple independent assignments, review and approval; no mutation',()=>{
  let task={ids:['me','other'],performers:{me:states[0],other:states[0]},state:states[0]};
  const step=(actor,action,to,manager=false,reason='')=>{
    const before=structuredClone(task);
    const changed=planTransition(core,{task,actor,action,to,reason,manager,visible:true});
    assert.ok(changed);assert.deepEqual(task,before);task={...task,...changed};
  };
  step('me','self',states[1]);
  step('me','self',states[2]);
  assert.equal(task.state,states[1]);
  assert.equal(task.performers.other,states[0]);
  step('other','self',states[1]);
  step('other','self',states[2]);
  assert.equal(task.state,states[2]);
  assert.equal(planTransition(core,{task,actor:'me',action:'approve',manager:false,visible:true}),null);
  step('manager','return','',true,'Исправить');
  assert.equal(task.state,states[1]);
  step('other','self',states[2]);
  step('me','self',states[2]);
  step('manager','approve','',true);
  assert.equal(task.state,states[3]);
});
test('reject corrupt tasks, unauthorized actions, absent reasons',()=>{
  const task={ids:['me'],performers:{me:states[0]},state:states[0]};
  const args={task,actor:'me',action:'self',to:states[4],manager:false,visible:true};
  assert.equal(planTransition(core,args),null);
  assert.equal(planTransition(core,{...args,reason:'   '}),null);
  assert.equal(planTransition(core,{...args,reason:'a'.repeat(1001)}),null);
  assert.equal(planTransition(core,{...args,reason:'нет времени',visible:false}),null);
  assert.equal(planTransition(core,{...args,reason:'нет времени',actor:'other'}),null);
  assert.equal(planTransition(core,{...args,task:{...task,state:states[2]},reason:'нет времени'}),null);
  assert.equal(planTransition(core,{...args,task:{...task,ids:['me','me']},reason:'нет времени'}),null);
  assert.equal(planTransition(core,{...args,reason:'нет времени'}).state,states[4]);
});
