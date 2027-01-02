(function (){
let s=0;
for(let i=8;i;i--)s = s * 33 + 1;
for(let i=1;i>0;i--){ let v = (()=>{let z=i;return ()=>z})()();
s = s * 1; }
return s;
})
