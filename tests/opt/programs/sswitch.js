()=>{const k=['a','b','c','d'];let s=0;for(let i=0;i<300;i++){switch(k[i&3]){case 'a':s+=1;break;case 'c':s+=30;break;default:s+=7}}return s}
