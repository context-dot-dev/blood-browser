()=>{let s=0;const v=[1,2,'3',4];for(let i=0;i<120;i++){const p={k:i,m:0};p.m=v[i>100?2:1];s+=p.k*p.m}return s}
