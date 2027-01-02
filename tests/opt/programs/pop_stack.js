(()=>{function walk(n){const st=[n],out=[];let steps=0;while(st.length){const x=st.pop();steps+=st.length;if(x>1){st.push(x>>1);st.push(x-(x>>1))}else out.push(x)}return steps+out.length}
function peek(a){const n=a.length,l=a[n-1],p=a.pop();return n*100+a.length*10+(l===p?1:0)+(a[n-1]===undefined?2:0)}
return()=>{let t=0,s='';for(let i=0;i<200;i++){t+=walk(i%23+1)+peek([i,i+1,i+2]);const h=[1,,3];h.pop();t+=h.pop()===undefined?1:0;t+=h.length}
const z=Object.freeze([1,2]);try{'use strict';z.pop()}catch(e){s+=e.name}return s+t+[].pop()}})()
