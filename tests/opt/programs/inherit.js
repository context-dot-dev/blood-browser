()=>{const p={m:5},v=[Object.create(p),{m:6},{q:1}];let s=0;for(let i=0;i<300;i++){const t=v[i%3].m;s+=t===undefined?100:t}return s}
