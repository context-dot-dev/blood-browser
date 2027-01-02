()=>{let h=7;for(let i=0;i<300;i++)h=Math.imul(h^i,16777619)+(i&3)|0;return h}
