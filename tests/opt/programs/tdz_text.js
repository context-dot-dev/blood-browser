(()=>{function f(i){let s=`${i}-${i%2?'odd':i/2}`;if(i===290){try{s+=(()=>{if(i)return q;let q=1})()}catch(e){s+=e.name}}{const{a,b:{c}={c:9}}=i%3?{a:1}:{a:2,b:{c:i}};s+=a+c}return s}
return()=>{let s='';for(let i=0;i<300;i++){const r=f(i);if(i%70<2||i===290)s+=r+';'}try{const{x}=null}catch(e){s+=e.name}return s}})()
