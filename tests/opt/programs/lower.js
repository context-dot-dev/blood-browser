()=>{const a=['Ab','cHarbor','x'];let s=0;for(let r=0;r<50;r++)for(let i=0;i<a.length;i++){let hit=a[i].toLowerCase().indexOf('harbor')>=0||a[i].toLowerCase().indexOf('b')>=0;if(hit)s+=i+1}return s}
