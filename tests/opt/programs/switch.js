()=>{let s=0;for(let i=0;i<300;i++){switch(i%7){case 0:s+=1;break;case 3:s+=30;break;case 5:s*=2;s%=1000;break;default:s+=7}}return s}
