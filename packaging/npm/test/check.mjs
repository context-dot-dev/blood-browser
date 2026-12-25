// Checks the npm package as a user meets it, inside a clean container whose registry has the packed tarballs.
//   node check.mjs 'npx -y @context-dot-dev/blood-browser' [DIRECT_PROGRAM]
// Runs under Node and Bun. DIRECT_PROGRAM, the program taken straight from the platform tarball, gives the exit
// statuses and output the launcher must reproduce. Prints one line per check and exits 1 if any failed.
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';

const runner = process.argv[2].split(' ');
const direct = process.argv[3];
let failed = 0;
const ok = (name, pass, detail = '') => {
  console.log((pass ? 'ok   ' : 'FAIL ') + name + (detail ? ' ' + detail : ''));
  if (!pass) failed++;
};
const run = (args, input) => spawnSync(runner[0], [...runner.slice(1), ...args], { input, encoding: 'utf8', timeout: 180000 });
const show = (r) => JSON.stringify({ status: r.status, signal: r.signal, stderr: (r.stderr || '').slice(-400), stdout: (r.stdout || '').slice(0, 200) });

// The first call fetches and installs: allow for it before timing anything.
let r = run(['version']);
const version = (r.stdout || '').trim();
ok('version', r.status === 0 && /^blood-browser \d+\.\d+\.\d+/.test(version) && r.stdout === version + '\n', show(r));
if (direct) {
  const d = spawnSync(direct, ['version'], { encoding: 'utf8' });
  ok('same version as the program', d.stdout === r.stdout, JSON.stringify([d.stdout, r.stdout]));
}

r = run(['html', 'example.com']);
ok('html example.com', r.status === 0 && r.stdout.includes('<title>Example Domain</title>'), show(r));

r = run(['text', '--html', '<h1>Hello from npm</h1>']);
ok('text --html', r.status === 0 && r.stdout.trim() === 'Hello from npm', show(r));

r = spawnSync(runner[0], [...runner.slice(1), 'screenshot', '--html', '<h1>Hi</h1>', '-o', '-'], { timeout: 180000 });
ok('screenshot to stdout is a PNG', r.status === 0 && r.stdout.length > 100 && r.stdout.subarray(0, 8).toString('hex') === '89504e470d0a1a0a',
  JSON.stringify({ status: r.status, bytes: r.stdout?.length, stderr: String(r.stderr).slice(-300) }));

// Exit statuses come through unchanged.
for (const args of [['html', 'nonexistent.invalid'], ['frobnicate'], ['html', '--nope', 'x']]) {
  r = run(args);
  const want = direct ? spawnSync(direct, args, { encoding: 'utf8' }).status : undefined;
  ok('exit status of ' + args.join(' '), r.status !== 0 && (want === undefined || r.status === want), 'got ' + r.status + (direct ? ', program ' + want : ''));
}

// MCP over stdin and stdout: nothing but the server's JSON-RPC lines on stdout.
await new Promise((resolve) => {
  const child = spawn(runner[0], [...runner.slice(1), 'mcp', '--tools', 'goto,tree'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '';
  const replies = new Map();
  const timer = setTimeout(() => { ok('mcp session finished in time', false, err.slice(-300)); child.kill('SIGKILL'); }, 120000);
  const send = (msg) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  child.stderr.on('data', (d) => (err += d));
  child.stdout.on('data', (d) => {
    out += d;
    let i;
    while ((i = out.indexOf('\n')) >= 0) {
      const line = out.slice(0, i);
      out = out.slice(i + 1);
      let msg;
      try { msg = JSON.parse(line); } catch { ok('mcp stdout is only JSON-RPC', false, JSON.stringify(line.slice(0, 200))); continue; }
      if (msg.jsonrpc !== '2.0') ok('mcp stdout is only JSON-RPC', false, line.slice(0, 200));
      if (msg.id === undefined) continue;
      replies.set(msg.id, msg);
      if (msg.id === 1) {
        ok('mcp initialize', msg.result?.serverInfo?.name === 'blood-browser', line.slice(0, 200));
        send({ method: 'notifications/initialized' });
        send({ id: 2, method: 'tools/list' });
      } else if (msg.id === 2) {
        const names = (msg.result?.tools || []).map((t) => t.name).sort().join(',');
        ok('mcp tools/list', names === 'goto,tree', names);
        send({ id: 3, method: 'tools/call', params: { name: 'goto', arguments: { url: 'https://example.com/' } } });
      } else if (msg.id === 3) {
        ok('mcp goto example.com', !msg.error && !msg.result?.isError, line.slice(0, 300));
        send({ id: 4, method: 'tools/call', params: { name: 'tree', arguments: {} } });
      } else if (msg.id === 4) {
        ok('mcp tree has the page text', JSON.stringify(msg.result || {}).includes('documentation examples'), line.slice(0, 300));
        child.stdin.end(); // EOF ends the server
      }
    }
  });
  child.on('exit', (code, signal) => {
    clearTimeout(timer);
    ok('mcp ends with status 0 at EOF', code === 0 && replies.size === 4, JSON.stringify({ code, signal, replies: replies.size, stderr: err.slice(-300) }));
    resolve();
  });
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'npm-check', version: '1' } } });
});

// Signals reach the program. A supervisor or MCP client sends SIGTERM to the command it started (npx itself);
// Ctrl-C sends SIGINT to the whole foreground process group. Either way serve must stop and free its port.
const connects = (port) => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1');
  s.on('connect', () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
for (const [what, signal, port] of [['SIGTERM to the command', 'SIGTERM', 19321], ['Ctrl-C (SIGINT to the group)', 'SIGINT', 19322]]) {
  const group = signal === 'SIGINT';
  const child = spawn(runner[0], [...runner.slice(1), 'serve', '--port', String(port)], { stdio: ['ignore', 'ignore', 'pipe'], detached: group });
  let up = false;
  for (let i = 0; i < 200 && !up; i++) { await sleep(100); up = await connects(port); }
  if (!up) { ok(what + ': serve started', false); child.kill('SIGKILL'); continue; }
  const exited = new Promise((resolve) => child.on('exit', (code, sig) => resolve({ code, sig })));
  if (group) process.kill(-child.pid, signal); else child.kill(signal);
  const result = await Promise.race([exited, sleep(20000).then(() => 'timeout')]);
  let closed = false;
  for (let i = 0; i < 100 && !closed; i++) { closed = !(await connects(port)); if (!closed) await sleep(100); }
  ok(what + ' stops serve and frees the port', result !== 'timeout' && closed, JSON.stringify({ result, closed }));
  if (result === 'timeout') try { process.kill(group ? -child.pid : child.pid, 'SIGKILL'); } catch {}
}

console.log(failed ? failed + ' failed' : 'all passed');
process.exit(failed ? 1 : 0);
