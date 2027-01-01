// The launcher's one-line messages on systems that have no program, by pretending to be them:
//   node launcher-systems.cjs PATH/TO/launcher.cjs
// Each case runs the launcher in a fresh Node with process.platform and process.arch replaced.
'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const launcher = path.resolve(process.argv[2]);
const packages = require(path.join(path.dirname(launcher), 'package.json')).optionalDependencies;
const cases = [
  ['win32', 'x64', packages['@context-dot-dev/blood-browser-win32-x64']
    ? /^blood-browser: the package @context-dot-dev\/blood-browser-win32-x64 is missing\./
    : /^blood-browser: there is no Windows program yet\. Use WSL .* or Docker: docker run/],
  ['win32', 'arm64', packages['@context-dot-dev/blood-browser-win32-x64']
    ? /^blood-browser: the Windows program requires x86-64/
    : /^blood-browser: there is no Windows program yet\./],
  ['darwin', 'x64', /^blood-browser: the Mac program needs Apple silicon\. On an Intel Mac use Docker: docker run --rm --pull=always/],
  ['freebsd', 'x64', /^blood-browser: there is no program for freebsd on x64\./],
  ['linux', 'ia32', /^blood-browser: there is no program for linux on ia32\./],
  ['linux', 'ppc64', /^blood-browser: there is no program for linux on ppc64\./],
];
let failed = 0;
function check(platform, arch, want, file = launcher) {
  const code = `Object.defineProperty(process, 'platform', {value: ${JSON.stringify(platform)}});
    Object.defineProperty(process, 'arch', {value: ${JSON.stringify(arch)}});
    process.argv = [process.argv[0], ${JSON.stringify(file)}, 'version'];
    require(${JSON.stringify(file)});`;
  const env = { ...process.env, npm_config_user_agent: '', npm_lifecycle_event: '', npm_execpath: '' };
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8', env });
  const lines = r.stderr.trimEnd().split('\n');
  const pass = r.status === 1 && r.stdout === '' && lines.length === 1 && want.test(lines[0]);
  console.log((pass ? 'ok   ' : 'FAIL ') + platform + '-' + arch + ': ' + r.stderr.trim());
  if (!pass) failed++;
}
for (const args of cases) check(...args);

// A direct invocation can find the package even when its executable is missing or lost its mode.
if (process.platform !== 'win32' && typeof process.execve === 'function') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blood-browser-launcher-'));
  try {
    const file = path.join(dir, 'launcher.cjs');
    const pkg = path.join(dir, 'node_modules', '@context-dot-dev', 'blood-browser-darwin-arm64');
    fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
    fs.copyFileSync(launcher, file);
    for (const dest of [dir, pkg]) fs.writeFileSync(path.join(dest, 'package.json'), '{"version":"1.0.0"}');
    check('darwin', 'arm64', /^blood-browser: .* is missing\. Reinstall /, file);
    fs.writeFileSync(path.join(pkg, 'bin', 'blood-browser'), '', { mode: 0o644 });
    check('darwin', 'arm64', /^blood-browser: .* is not executable\./, file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
process.exit(failed ? 1 : 0);
