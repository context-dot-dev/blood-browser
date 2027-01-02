"""Run all non-DOM tiergap kernels; stdout is JSON lines."""
from pathlib import Path
import tempfile,subprocess,re,json,sys
root=Path(__file__).parent
source=(root/'tiergap/kernels.js').read_text().split('const K =')[0]
failed=[]
with tempfile.TemporaryDirectory() as d:
 for name in re.findall(r'^F\.(\w+) =',source,re.M):
    if name.startswith('react'): continue
    fixture=''
    if name in ('richards','deltablue'):
        fixture='function BenchmarkSuite(){} function Benchmark(){} function alert(msg){throw Error(msg)}\n'+(root/f'fixtures/{name}.js').read_text()
    script=fixture+'\n;(()=>{'+source+'\nreturn F.'+name+'()})()'
    p=Path(d)/'kernel.js'
    p.write_text(script)
    r=subprocess.run([sys.argv[1],'baseline',p,sys.argv[2],*sys.argv[3:]],text=True,capture_output=True)
    if r.returncode:
        failed.append(name); print(name,r.returncode,r.stderr[:200],file=sys.stderr);continue
    *counts,line=r.stdout.strip().splitlines()
    result,*stats=line.split('\t')
    node=0
    hot=0
    if not counts:
        program='const f=eval(require("fs").readFileSync(process.argv[1],"utf8"));for(let i=0;i<3;i++)f();let t=process.hrtime.bigint(),v;for(let i=0;i<'+sys.argv[2]+';i++)v=f();console.log(v,Number(process.hrtime.bigint()-t)/'+sys.argv[2]+')'
        ans,ns=subprocess.check_output(['node','--jitless','-e',program,p],stderr=subprocess.DEVNULL,text=True).split()
        assert ans==result,(name,ans,result)
        node=float(ns)
        ans,ns=subprocess.check_output(['node','-e',program,p],text=True).split()
        assert ans==result,(name,ans,result)
        hot=float(ns)
    print(json.dumps([name,list(map(int,stats)),dict(x.split() for x in counts),node,hot]),flush=True)

if failed: raise SystemExit("failed: "+", ".join(failed))
