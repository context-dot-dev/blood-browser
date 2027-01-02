()=>{const v=[{x:1},{a:1,x:2},{b:1,c:2,x:3},{x:4,y:1}];let s=0;for(let i=0;i<400;i++)s=(s*3+v[i&3].x)|0;return s}
