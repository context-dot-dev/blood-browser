()=>{let s=0.5,t=1;for(let i=0;i<200;i++){s=s*1.01+i;t=s>50?t+1:t-0.5;if(s<=20.5)t+=2;s-=t}return s+t}
