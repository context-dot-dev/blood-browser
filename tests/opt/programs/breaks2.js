()=>{const a=[1,2,3];let s=0;for(let i=0;i<3;i++){let hit=false;for(let j=0;!hit&&j<3;j++)hit=j>1;if(hit)s+=i+1}return s}
