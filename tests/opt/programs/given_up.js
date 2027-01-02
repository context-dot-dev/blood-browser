(function (){
let s=0;
{
let x=0, y=1;
let f=()=>x, g=v=>{ return x+y};
let i=1; while(++i<8){x="-1";
{ let v = g()+f()+x;
s = (s * 33 + (v !== v ? 83 : v === 0 && 1/v < 0 ? 97 :
typeof v === "string" ? v.length * 31 + (v.charCodeAt(0)|0) :
v === undefined ? 53 : v === null ? 59 : (+v * 17)|0)) | 0; }}
}
{
let hits=0, p={field:12}, o=Object.create(p);
outer: for(let i=0;i<98;i++){if (i === 6) Object.defineProperty(p,"field",{configurable:true,get(){},set(v){}});
let v = o.field;}
}
return s|0;
})
