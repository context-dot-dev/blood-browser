// The launcher's one-line messages on systems that have no program, by pretending to be them:
//   node launcher-systems.cjs PATH/TO/launcher.cjs
// Each case runs the launcher in a fresh Node with process.platform and process.arch replaced.
'use strict';
const { spawnSync } = require('node:child_process');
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
  ['darwin', 'x64', /^blood-browser: the Mac program needs Apple silicon\. On an Intel Mac use Docker/],
  ['freebsd', 'x64', /^blood-browser: there is no program for freebsd on x64\./],
  ['linux', 'ia32', /^blood-browser: there is no program for linux on ia32\./],
  ['linux', 'ppc64', /^blood-browser: there is no program for linux on ppc64\./],
];
let failed = 0;
for (const [platform, arch, want] of cases) {
  const code = `Object.defineProperty(process, 'platform', {value: ${JSON.stringify(platform)}});
    Object.defineProperty(process, 'arch', {value: ${JSON.stringify(arch)}});
    process.argv = [process.argv[0], ${JSON.stringify(launcher)}, 'version'];
    require(${JSON.stringify(launcher)});`;
  const r = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
  const lines = r.stderr.trimEnd().split('\n');
  const pass = r.status === 1 && r.stdout === '' && lines.length === 1 && want.test(lines[0]);
  console.log((pass ? 'ok   ' : 'FAIL ') + platform + '-' + arch + ': ' + r.stderr.trim());
  if (!pass) failed++;
}
process.exit(failed ? 1 : 0);
