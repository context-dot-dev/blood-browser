(()=>{const log=[];class Q{constructor(){this.n=0}push(x){this.n+=x;return this}pop(){return this.n--}get(k){return k+this.n}add(x){log.push(x);return x}}
function go(q,i){q.push(i);const a=q.pop();return a+q.get(i)+q.add(i%3)}function arr(a,i){return a.push(i)+a.push(i,i)+a.pop()}
return()=>{log.length=0;let t=0;const q=new Q,m=new Map([[1,2]]),st=new Set;for(let i=0;i<260;i++){t+=go(q,i)%1009+arr([1],i)+m.get(1);st.add(i&7)}return t+log.length+st.size}})()
