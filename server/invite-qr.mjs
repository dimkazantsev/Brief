import QRCode from './vendor/qr/index.js';
import levels from './vendor/qr/QRErrorCorrectLevel.js';
export function inviteLink(origin,token){
 const url=new URL('/registration.html',origin);
 if(url.protocol!=='https:'||url.username||url.password||!/^[a-f0-9]{64}$/.test(token))throw Error('invalid invitation');
 url.hash='invite='+token;return url.href;
}
export function qrSvg(link){
 if(typeof link!=='string'||link.length>512||!/^[\x20-\x7e]+$/.test(link))throw Error('invalid QR payload');
 const qr=new QRCode(-1,levels.M);qr.addData(link);qr.make();const n=qr.getModuleCount();let path='';
 for(let y=0;y<n;y++)for(let x=0;x<n;x++)if(qr.isDark(y,x))path+=`M${x+4} ${y+4}h1v1h-1z`;
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n+8} ${n+8}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path fill="black" d="${path}"/></svg>`;
}
