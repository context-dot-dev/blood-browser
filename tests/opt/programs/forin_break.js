(()=>{function f(o,stop){let n=0;outer:for(const k in o){for(const j in o){if(j===stop)continue outer;if(k==='c')break outer;n++}n+=100}return n}
return()=>{let t=0;for(let i=0;i<500;i++)t+=f(i%4?{a:1,b:2,c:3}:{a:1,b:2},i%3?'b':'zz');return t}})()
