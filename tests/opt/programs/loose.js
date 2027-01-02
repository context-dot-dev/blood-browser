()=>{const v=[0,1,'1','',null,undefined,true,{},1.5];let s=0;for(let r=0;r<20;r++)for(let i=0;i<9;i++){if(v[i]==null)s+=i;if(v[i]!=null)s+=100;for(let j=0;j<9;j++)if(v[i]==v[j])s+=i*j+1}return s}
