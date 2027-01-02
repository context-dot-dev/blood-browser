()=>{const a=['q','harbor','z'],rows=[];for(let i=0;i<a.length;i++){if(a[i].indexOf('harbor')>=0)rows.push(i)}rows.sort((x,y)=>x-y);return rows.length*10+rows[0]}
