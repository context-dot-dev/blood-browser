()=>{const a=[];let s=0;for(let i=0;i<300;i++){s+=a.push(i*2);if(i%70===3)a.length=2}for(let i=0;i<a.length;i++)s=s*7%10007+a[i];return s}
