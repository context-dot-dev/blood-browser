(function hot(){
let s=89;
{
let arr=Array(4);
let i=-1; outer: while(++i<98){let j=i-3;
          if (i === 4) { Object.defineProperty(arr,"1",{get(){return 42}}); }

          { let v = arr[j] + arr.length;
    s = (s * 33 + (v !== v ? 83 : v === 0 && 1/v < 0 ? 97 :
      typeof v === "string" ? v.length * 31 + (v.charCodeAt(0)|0) :
      v === undefined ? 53 : v === null ? 59 : (+v * 17)|0)) | 0; }}
{ let v = arr.length;
    s = (s * 33 + (v !== v ? 83 : v === 0 && 1/v < 0 ? 97 :
      typeof v === "string" ? v.length * 31 + (v.charCodeAt(0)|0) :
      v === undefined ? 53 : v === null ? 59 : (+v * 17)|0)) | 0; }
}
{
function select(x){switch(x){case 0:return 9;case 1:case 2:return x;case 3:return -1;default:return 7}}
let i=-1; outer: do{++i; inner: for(let j=0;j<7;j++){
          if(j===6 && (i&1)) continue outer;
          if(j===i) continue;
          s=(s + select((i+j)%5))|0;
        }}while(i<96);

}
return s|0;
})
