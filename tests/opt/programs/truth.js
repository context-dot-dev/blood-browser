()=>{const v=[0,1,'', 'a',null,undefined,true,false,{},NaN,1.5,-0,[],10n,0n];let s=0;for(let r=0;r<30;r++)for(let i=0;i<v.length;i++){const x=v[i];if(x)s+=i;if(!x)s+=100*i;s+=x?1:2}return s}
