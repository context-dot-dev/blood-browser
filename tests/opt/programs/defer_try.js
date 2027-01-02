(()=>{
  const rows=[];for(let i=0;i<60;i++)rows.push({v:i,k:i%3?'a':'b',n:i*1.5});
  const log=[];
  function inner(a,at,odd){let s=0;for(const r of a){if(r.v===at)s+=odd(r);else s=(s+r.v)|0}return s}
  function guard(o,i){let t=0;try{t=o.v+i;if(t>1e9)throw t}catch(e){t=-1}return t}
  function fin(o,i){let t=0;try{t=o.v*2;if(i===77)throw new Error('x'+i)}finally{t+=1;log.push(t&7)}return t}
  function scoped(a){let s=0;for(const r of a){const g=()=>r.v;try{if(r.v<0)throw 1;s=(s+r.v)|0}catch{s+=100}finally{s+=g()&1}}return s}
  function breaks(a){let s=0;out:for(const r of a){for(const q of a){if(q.v>r.v)continue out;if(q.v===50)break out;s=(s+q.v)|0}}return s}
  function nested(o){try{try{return o.v.x.y}catch(e){return o.v+e.constructor.name.length}}finally{log.push(3)}}
  const bad={get v(){throw new RangeError('no')}};
  const trap={get v(){return 5}};
  function* gen(){try{yield rows[1];yield rows[2]}finally{log.push(9)}}
  return ()=>{let s=0;log.length=0;
    for(let i=0;i<40;i++){
      s=(s+inner(rows,i,r=>r.n))|0;s=(s+guard(rows[i],i)+guard({v:i},1e9))|0;s=(s+scoped(rows)+breaks(rows))|0;
      try{s+=fin(rows[i],i)}catch(e){s+=e.message.length}
      s+=nested(rows[i]);
    }
    for(const o of [bad,trap,{v:2.5},{v:'7'},null,rows[3]])s=(s+guard(o,1)*2)|0;
    try{fin(rows[0],77)}catch(e){s+=e.message.length}
    try{s+=inner([rows[0],bad,rows[1]],0,r=>1)}catch(e){s+=e.message.length}
    try{s+=inner([rows[0],{v:1.5},null],0,r=>1)}catch(e){s+=e.constructor.name.length}
    for(const g of gen()){s+=g.v;break}
    return s+':'+log.length+':'+log.slice(-9).join('')}
})()
