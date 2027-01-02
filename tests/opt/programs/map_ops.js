(()=>{const nan=NaN;return()=>{const m=new Map(),s=new Set();let t=0,out='';const ks=[1,'1',1.5,nan,-0,'long key '+t,null,undefined,true,m];
for(let i=0;i<600;i++){const k=ks[i%10];if(!m.has(k)){m.set(k,i)}else{m.set(k,m.get(k)+1)}s.add(i%23);t+=m.get(k)+(s.has(i%31)?1:0);if(i%200===199){m.delete(k);t+=m.size}}
for(const[k,v]of m)out+=String(k===m?'m':k)+v+',';return out+t+s.size+(m.set(5,6)===m)+(s.add(1)===s)+m.get('none')}})()
