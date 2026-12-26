// Publish the exact tarballs tested in the unprivileged job. No build or lifecycle scripts here.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const registry = 'https://registry.npmjs.org/';
const launcher = '@context-dot-dev/blood-browser';
// Verify the new platform first so a missing trusted publisher cannot leave a partial Unix release.
const packages = ['-win32-x64', '-linux-x64', '-linux-arm64', '-darwin-arm64', ''].map(suffix => launcher + suffix);

async function metadata(name) {
  const res = await fetch(registry + name.replaceAll('/', '%2f'), {
    headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(15000),
  });
  // A package with a new trusted publisher may not have any versions yet.
  if (res.status === 404 && name === launcher + '-win32-x64') return { versions: {} };
  if (!res.ok) throw new Error(name + ': registry returned ' + res.status);
  return res.json();
}

function publish(file) {
  execFileSync('npm', ['publish', file, '--registry', registry, '--access', 'public', '--tag', 'latest',
    '--ignore-scripts', '--provenance'], { stdio: 'inherit' });
}

export async function publishAll(version, read = metadata, upload = publish) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid release version');
  for (const name of packages) {
    const file = 'npm/' + name.slice(1).replaceAll('/', '-') + '-' + version + '.tgz';
    const expected = 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');
    const matches = doc => {
      const existing = doc.versions[version];
      if (!existing) return false;
      if (existing.dist.integrity !== expected) throw new Error(name + '@' + version + ' has different contents');
      return true;
    };
    if (!matches(await read(name))) {
      upload(file);
      // The launcher has exact optional dependencies. Don't expose it before all four resolve.
      for (let attempt = 0; !matches(await read(name)); attempt++) {
        if (attempt >= 24) throw new Error(name + '@' + version + ' not visible after publishing');
        await sleep(5000);
      }
    }
    console.log('Verified ' + name + '@' + version);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  if (env.GITHUB_REPOSITORY !== 'context-dot-dev/blood-browser' || env.GITHUB_REF !== 'refs/heads/main' ||
      env.GITHUB_EVENT_NAME !== 'push' || !env.ACTIONS_ID_TOKEN_REQUEST_URL) {
    throw new Error('Publishing requires the main branch GitHub Actions OIDC job');
  }
  await publishAll(process.argv[2]);
}
