// usage: node tests/smoke/worker-cleanup.mjs path/to/blood-browser
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32';

// A zombie has already exited, even if the system hasn't yet reaped it after
// an uncatchable parent signal. Windows has no zombies.
function processes() {
  if (windows) {
    const rows = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }'], { encoding: 'utf8', timeout: 15000 });
    return rows.trim().split(/\r?\n/).map(row => {
      const [pid, ppid] = row.split(' ').map(Number);
      return { pid, ppid, zombie: false };
    });
  }
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,state='], { encoding: 'utf8', timeout: 2000 });
  return rows.trim().split('\n').map(row => {
    const [pid, ppid, state] = row.trim().split(/\s+/);
    return { pid: Number(pid), ppid: Number(ppid), zombie: state.startsWith('Z') };
  });
}

async function waitFor(emitter, event, signal, message) {
  try {
    await once(emitter, event, { signal });
  } catch (error) {
    if (error.name === 'AbortError') assert.fail(message);
    throw error;
  }
}

async function interrupt(bin, signal, code, blocked) {
  // Hold both jobs until we have observed their workers.
  const pending = new Map();
  const server = createServer((req, res) => {
    pending.set(req.url, res);
    res.on('close', () => pending.delete(req.url));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  let parent;
  const running = () => parent.exitCode === null && parent.signalCode === null;
  try {
    parent = spawn(bin, ['html', '-j', '2', '--timeout-ms', '60000', base + '/one', base + '/two'],
      { stdio: ['ignore', blocked ? 'pipe' : 'ignore', 'inherit'] });
    await once(parent, 'spawn');
    const readyBy = performance.now() + 15000;
    while (!pending.has('/one') || !pending.has('/two')) {
      assert(running(), `batch exited early: ${parent.exitCode ?? parent.signalCode}`);
      assert(performance.now() < readyBy, `waiting for both requests; got ${[...pending.keys()]}`);
      await delay(25);
    }

    // Snapshot the direct children first: leaked workers will be reparented.
    const workers = processes().filter(p => p.ppid === parent.pid && !p.zombie).map(p => p.pid);
    assert.equal(workers.length, 2, `expected two active workers, got ${workers}`);
    if (blocked) {
      // Much larger than the pipe buffer. Wait for output to start without
      // draining it; the second worker is still waiting for its response.
      const first = pending.get('/one');
      first.writeHead(200, { 'Content-Type': 'text/html' });
      first.end(`<div data-pad="${'x'.repeat(4 << 20)}">one</div>`);
      await waitFor(parent.stdout, 'readable', AbortSignal.timeout(15000), 'no output within 15s');
      assert(parent.stdout.readableLength > 0, 'batch produced no output');
    }

    // Listing processes takes about a second on Windows.
    const deadline = AbortSignal.timeout(windows ? 15000 : 5000);
    assert(parent.kill(signal));
    await waitFor(parent, 'exit', deadline, `batch did not exit within 5s of ${signal}`);
    for (;;) {
      const left = processes().filter(p => workers.includes(p.pid) && !(code === null && p.zombie));
      assert(!deadline.aborted, `worker cleanup timed out: ${left.map(p => p.pid)}`);
      if (!left.length) break;
      await delay(25);
    }
    assert.deepEqual([parent.exitCode, parent.signalCode], [code, code === null ? signal : null]);
  } finally {
    if (parent?.pid && running()) parent.kill('SIGKILL');
    parent?.stdout?.destroy();
    server.close();
    server.closeAllConnections();
  }
}

export async function workerCleanup(bin, check) {
  // A null code means the OS terminated the parent directly, not the poll loop.
  // On Windows every signal from Node does that.
  for (const [signal, code, blocked] of windows ? [['SIGKILL', null], ['SIGKILL', null, true]] : [
    ['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129], ['SIGKILL', null],
    ['SIGTERM', null, true],
  ]) {
    const name = `multi-URL: ${signal} to parent stops all workers${blocked ? ' with blocked stdout' : ''}`;
    try {
      await interrupt(bin, signal, code, blocked);
      check(name, true);
    } catch (e) { check(name, false, e); }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await workerCleanup(resolve(process.argv[2]), (name, ok, error) => {
    if (ok) console.log('ok  ', name);
    else { console.error('FAIL', name, error); process.exitCode = 1; }
  });
}
