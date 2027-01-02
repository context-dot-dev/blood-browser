(()=>{function f(x,y,n){let s=0;for(let i=0;i<n;i++){const v=x<=y&&y%y;s+=+v||0;const w=y>0?x%y:7;s+=w;if(y<-1)s+=x%y}return s}
function g(x,y){let s=0,k=y;while(y>0){s+=x%y;if(++s>9||--k<0)break}return s}
return()=>{let t=0;for(let i=0;i<300;i++)t+=f(i%9,i%5-2,6)+f(1,0,3)+f(-2147483648,-1,2)+g(i,i%4)+g(5,0);return t}})()
