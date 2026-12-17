// Browser IANA data supplies civil-time conversion; business permissions stay on the server.
const formatters=new Map();
function formatter(zone){
 if(!formatters.has(zone)){
  if(formatters.size>=8)formatters.clear();
  formatters.set(zone,new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}));
 }
 return formatters.get(zone);
}
export function validZone(zone){try{formatter(zone);return typeof zone==='string'&&zone.length>0}catch{return false}}
export function civilDate(value,zone){
 const p=Object.fromEntries(formatter(zone).formatToParts(new Date(value)).filter(x=>x.type!=='literal').map(x=>[x.type,Number(x.value)]));
 return new Date(Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second));
}
export function localValue(value,zone){return civilDate(value,zone).toISOString().slice(0,16)}
// Reject nonexistent and ambiguous wall times in forms; midnight bounds use compatible disambiguation.
export function wallDate(value,zone,boundary=false){
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return new Date(NaN);
 const target=new Date(value+':00Z');
 if(!Number.isFinite(+target)||target.toISOString().slice(0,16)!==value)return new Date(NaN);
 const offsets=new Set([-36,-12,0,12,36].map(h=>{
  const sample=new Date(+target+h*3600000);return +civilDate(sample,zone)-+sample;
 }));
 const guesses=[...offsets].map(offset=>new Date(+target-offset)).sort((a,b)=>a-b);
 const exact=guesses.filter(d=>+civilDate(d,zone)===+target);
 if(exact.length===1||boundary&&exact.length)return exact[0];
 if(boundary&&!exact.length){
  const after=guesses.filter(d=>+civilDate(d,zone)>+target).sort((a,b)=>+civilDate(a,zone)-+civilDate(b,zone));
  if(after.length)return after[0];
 }
 return new Date(NaN);
}
export function calendarWeek(now,zone,offset=0){
 const start=civilDate(now,zone);start.setUTCHours(0,0,0,0);
 start.setUTCDate(start.getUTCDate()-(start.getUTCDay()+6)%7+offset*7);
 const days=Array.from({length:7},(_,i)=>{const d=new Date(start);d.setUTCDate(d.getUTCDate()+i);return d});
 const end=new Date(start);end.setUTCDate(end.getUTCDate()+7);
 return {days,start:wallDate(start.toISOString().slice(0,16),zone,true),end:wallDate(end.toISOString().slice(0,16),zone,true)};
}
