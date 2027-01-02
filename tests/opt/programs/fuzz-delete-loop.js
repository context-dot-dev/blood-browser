(function (){
let s=0;
{
let o={a:3,k4:4};
let i=0; do{++i; if (i === 2) delete o.k4;
{ let v = o.k4;
s = v; }}while(i<2);
}
{
let i=1; while(++i<8){}
}
return s|0;
})
