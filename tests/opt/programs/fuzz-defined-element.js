(function (){
let s=0;
{
let p=0,o={0:p,x:5};
for(let i=3;i;i--)if (i) Object.defineProperty(o,0,{0:3,0:0});
}
{
let x=0;
let f=()=>++x, g=v=>{};
for(let i=4;i;i--){ let v = g(f());
}
}
return s;
})
