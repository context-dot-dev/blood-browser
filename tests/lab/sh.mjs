// Run an explicit shell script through stdin; regular commands must use util.run.
import {spawn} from 'node:child_process';
export function shell(script,{cwd,env,input,timeout=30000,cap=32<<20}={}) {
  return new Promise(resolve => {
    const child=spawn('/bin/sh',['-es'],{cwd,env,detached:true,stdio:['pipe','pipe','pipe']});
    const out=[],err=[];let no=0,ne=0,done=false;
    const kill=()=>{try{process.kill(-child.pid,'SIGKILL')}catch{}};
    const timer=setTimeout(kill,timeout);
    child.stdout.on('data',d=>{if(no<cap)out.push(d);no+=d.length}); child.stderr.on('data',d=>{if(ne<cap)err.push(d);ne+=d.length});
    child.stdin.end(input === undefined ? script : input);
    child.on('close',(code,signal)=>{if(done)return;done=true;clearTimeout(timer);resolve({code,signal,timedOut:signal==='SIGKILL',stdout:Buffer.concat(out),stderr:Buffer.concat(err).toString('utf8')})});
    child.on('error',error=>{if(done)return;done=true;clearTimeout(timer);resolve({code:null,signal:null,error:String(error),timedOut:false,stdout:Buffer.concat(out),stderr:Buffer.concat(err).toString('utf8')})});
  });
}
