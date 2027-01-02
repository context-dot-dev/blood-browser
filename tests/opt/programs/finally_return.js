(()=>{function f(a,b){let x=a*2,o={v:b},s='';try{x+=b;if(x&1)return x;s+=x;return s}finally{x=x+1;o.v+=x;if(o.v%5===0)return o.v;last=o.v+s.length}}let last=0;
function g(n){let t=0;for(let i=0;i<n;i++){try{t+=i;if(i===3)return t*10+last;continue}finally{t++;last=t}}return-t}
function h(n){for(const v of[1,2,3]){try{if(v===n)return v+last}catch(e){return 0}}try{return last}finally{last=n}}
return()=>{last=0;let r='',t=0;for(let i=0;i<220;i++){const q=f(i,i%7);t+=g(i%6)+h(i%5);if(i%40===0)r+=q+','}return r+t+last}})()
