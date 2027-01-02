()=>{let s=0;for(let i=0;i<300;i++){const p={x:i,y:i+1,next:null},q={x:p.y,y:p.x,next:p},a=[p,q,i];s=(s+q.next.x+a.length+q.x)|0}return s}
