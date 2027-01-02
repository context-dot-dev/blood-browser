(()=>()=>{const a=[1,,3,,5];let s='';for(let k=0;k<120;k++){let n=0;a.forEach((v,i)=>{n+=i});const m=a.map(v=>v*2);if(k%40===0)s+=n+','+(1 in m)+m.length+a.filter(()=>true).length+a.find(v=>v===undefined)}
Array.prototype[1]=7;try{let n=0;for(let k=0;k<50;k++)a.forEach(v=>{n+=v});s+=n}finally{delete Array.prototype[1]}return s})()
