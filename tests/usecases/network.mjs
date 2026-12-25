import assert from 'node:assert/strict';

export function network({site,add,api,cli}) {
  const {plain,secure,proxy:{urls,log}} = site;
  const auth = 'Basic '+Buffer.from('user:pass').toString('base64');
  const headers = {Authorization:auth,'X-Edition':'weekly'};
  const user_agent = 'FixtureReader/2', language = 'fr-CA,fr;q=0.8';
  const options = {headers,user_agent,language,cookies:{region:'qc'}};
  const target = site.route('/edition',(q,r)=>{
    r.setHeader('content-type','text/html');
    const h = q.headers;
    const values = [q.method,h['x-edition'],h['user-agent'],h['accept-language'],h.cookie,
      h.authorization===auth?'member':'guest',h['proxy-authorization']?'leak':'clean'];
    r.end('<h1>'+values.join(' / ')+'</h1>');
  });
  const reader = 'GET / weekly / FixtureReader/2 / fr-CA,fr;q=0.8 / region=qc / member / clean';
  for (const code of [301,302,303,307,308]) {
    const url = site.route('/news/'+code,(_,r)=>{r.writeHead(code,{location:'../edition'});r.end();});
    add('redirect/'+code,()=>api('text',{url,...options},reader));
    add('redirect/'+code+'/final',()=>api('evaluate',{url,script:'location.href'},target));
    add('redirect/'+code+'/cli',async()=>{
      const c = await cli(['markdown','-A',user_agent,'--language',language,'-b','region=qc',
        '-H','Authorization: '+auth,'-H','X-Edition: weekly',url]);
      assert.equal(c.code,0,c.stderr);
      assert.equal(c.stdout.toString(),'# '+reader+'\n');
    });
  }
  const refresh = site.page('/refresh','<meta http-equiv=refresh content="0;url=/edition">wait');
  add('redirect/meta',()=>api('text',{url:refresh,...options},reader));
  for (const [mode,opts,want] of [
    ['anonymous',{url:plain+'/x/auth/basic'},'no'],
    ['authorization',{url:plain+'/x/auth/basic',headers},'welcome'],
    ['userinfo',{url:plain.replace('://','://user:pass@')+'/x/auth/basic'},'welcome']
  ]) add('auth/'+mode,()=>api('text',opts,want));

  for (const scheme of ['http','https','socks5','socks5h']) for (const password of [false,true]) {
    const socks = scheme.startsWith('socks'), remote = scheme==='socks5h';
    const name = (socks?'socks5':scheme)+(password?'Auth':'');
    const proxy = urls[name].replace('socks5:',scheme+':');
    const prefix = 'proxy/'+scheme+'/'+(password?'password':'open');
    for (const tls of [false,true]) {
      const url = (tls ? secure('good') : plain).replace('127.0.0.1',remote?'localhost':'127.0.0.1')+'/edition';
      const opts = {url,...options,proxy,insecure:tls||scheme==='https',no_proxy:['not-this-host.localhost']};
      add(prefix+'/'+(tls?'tls':'clear'),async()=>{
        const before = log.length;
        await api('text',opts,reader);
        // Each (listener, target, named) occurs once; a silent direct fallback cannot pass.
        const want = {proxy:name,authorized:true,kind:socks?'socks5':tls?'connect':'forward',
          target:socks||tls?new URL(url).host:url,...(socks?{named:remote}:{})};
        assert(log.slice(before).some(e=>Object.entries(want).every(([k,v])=>v===e[k])),JSON.stringify(want));
      });
    }
    // A bypass must work even when its configured proxy cannot forward.
    const unavailable = password ? proxy.replace(/:[^:]*@/,':bad@') :
      urls[name+'Auth'].replace('socks5:',scheme+':').replace(/\/\/.*@/,'//');
    add(prefix+'/bypass',()=>api('text',{...options,url:target,proxy:unavailable,
      no_proxy:[password?'*':'127.0.0.1']},reader));
  }

  for (const [name,path,text] of [
    ['slow','/x/delay/80','waited 80'],['split','/x/slow-html','one\n\ntwo\n\nthree'],
    ['drip','/x/drip?bytes=5&ms=15','abcde'],['sniff','/x/no-type','sniff me']
  ]) add('wire/'+name,()=>api('text',{url:plain+path},text));
  for (const http2 of [true,false]) {
    add('wire/'+(http2?'alpn':'http1'),()=>api('evaluate',{url:secure('good')+'/x/headers',
      insecure:true,http2,script:'JSON.parse(document.body.textContent).httpVersion'},http2?'2.0':'1.1'));
  }
  for (const code of [200,401,403,404,429,500,503]) {
    const url = plain+'/x/status/'+code;
    add('wire/origin-'+code,()=>api('text',{url,json:true},(out,r)=>{
      assert.deepEqual(out,{url,status:code,title:String(code),content_type:'text/plain; charset=utf-8',
        content:'Status '+code,notes:[],request_id:r.headers.get('x-request-id')});
    },{type:'application/json'}));
  }
}
