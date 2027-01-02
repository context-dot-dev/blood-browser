()=>{let s=0,l=null;for(let i=0;i<200;i++){const p={x:i,y:1.5};p.x+=2;if(i===150)l=p;p.y=p.x*2;s+=p.y+(i===170?l.y:0)}return s}
