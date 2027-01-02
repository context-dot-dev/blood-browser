(()=>()=>{let s='';for(let k=0;k<80;k++){const a=[1,2,3,4,5,6];let n=0;a.forEach((v,i)=>{n+=v;if(i===1)a.pop();if(i===2)a.push(9,9);if(i===3&&k%7===3)a.length=0;if(i===0&&k%5===4)delete a[4]});
const m=a.map((v,i)=>{if(i===0)a[3]=k;return v+1});if(k%20<8)s+=n+':'+m+';'}return s})()
