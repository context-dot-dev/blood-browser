import http from "node:http";
import { spawn } from "node:child_process";
const wav = Buffer.alloc(8044);
wav.write("RIFF", 0);
wav.writeUInt32LE(8036, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24);
wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(8000, 40);
let hits = 0;
const server = http.createServer((q, r) => {
  hits++;
  const b =
    q.url === "/tone.wav"
      ? wav
      : q.url === "/bad.wav"
        ? wav.subarray(0, 20)
        : null;
  if (!b) {
    r.writeHead(404);
    return r.end();
  }
  r.writeHead(200, { "content-type": "audio/wav" });
  r.end(b);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const p = server.address().port;
const html = `<body><output id="result">pending</output></body><script>let e=[],done=()=>{document.getElementById('result').textContent=e.sort().join(',')},g=new Audio('http://127.0.0.1:${p}/tone.wav'),b=new Audio('http://127.0.0.1:${p}/bad.wav'),m=new Audio('http://127.0.0.1:${p}/missing.wav');g.onloadedmetadata=()=>{e.push('metadata:'+g.duration);done()};g.onerror=()=>{e.push('good-error');done()};b.onerror=()=>{e.push('bad-error');done()};m.onerror=()=>{e.push('missing-error');done()};g.load();b.load();m.load()</script>`;
const started = performance.now(),
  child = spawn(process.env.BLOOD_BROWSER, [
    "html",
    "--wait-until",
    "settled",
    "--settle-ms",
    "800",
    "--html",
    html,
    `http://127.0.0.1:${p}`,
  ]);
let out = "",
  err = "";
child.stdout.on("data", (x) => (out += x));
child.stderr.on("data", (x) => (err += x));
const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
const code = await new Promise((ok) => child.on("close", ok));
clearTimeout(timer);
const body =
  out.match(/<output[^>]*id="result"[^>]*>([^<]*)<\/output>/)?.[1] ?? "";
const pass = code === 0 && body === "bad-error,metadata:0.5,missing-error";
console.log(
  JSON.stringify({
    status: code,
    pass,
    body,
    elapsed_ms: Math.round(performance.now() - started),
    hits,
    err: err.trim(),
  }),
);
server.close();
if (!pass) process.exitCode = 1;
