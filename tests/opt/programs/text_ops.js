(()=>{const w=['alpha','beta','gam'+'ma','\u4f60\u597d\u4f60','x'.repeat(40)+'tail',''];function scan(s){let n=0,o='';for(let i=0;i<=s.length;i++){const c=s.charCodeAt(i);if(c===c)n=(n*31+c)|0;o=s.charAt(i)+o}return n+o.length}
function cmp(a,b){return(a<b?1:0)+(a<=b?2:0)+(a>b?4:0)+(a===b?8:0)+(a==b?16:0)}
function look(s,i){const c=s[i],t=s+i;let k=0;if(c==='a')k++;if(c<'n')k+=2;if(t.indexOf('a')>=0)k+=4;if(t.includes('ta'))k+=8;if(/am/.test(t))k+=16;return k+t.indexOf('zz')}
return()=>{let t=0,s='';for(let i=0;i<420;i++){const a=w[i%6],b=w[(i*5+1)%6],j=[a.slice(0,2),a.slice(2)].join('');t+=scan(a)+cmp(a,b)*3+cmp(a,j)*5+look(a,i%6);if(i%83===0)s+=cmp(j,a)+RegExp.lastMatch+Math.round(i/8-7)+','+Object.is(Math.round(-.2),-0)+';'}return t+s}})()
