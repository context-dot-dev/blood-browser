(()=>{const o=[1,null,2];return ()=>{let s=0,t=0;for(let i=0;i<9;i++){try{t=i;s+=o[i%3].x===undefined?1:2}catch(e){s+=t}finally{s+=3}}return s}})()
