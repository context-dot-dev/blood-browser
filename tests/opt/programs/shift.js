()=>{let s=1;for(let i=0;i<200;i++){s=(s<<(i&7))^(s>>>3)^(s>>(i&3));s=s&0xffffff|1}return s}
