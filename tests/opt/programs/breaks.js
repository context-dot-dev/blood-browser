()=>{const a=[[1,2],[3],[],[4,5,6]];let s=0;for(let i=0;i<a.length;i++){let hit=false;for(let j=0;!hit&&j<a[i].length;j++)hit=a[i][j]>1;if(hit)s+=i+1}return s}
