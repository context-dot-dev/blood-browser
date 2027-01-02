()=>{let s=0;for(let i=-20;i<200;i++){s+=(i*7)%13;s+=i%8;s=(s+(i/3|0))|0}return s}
