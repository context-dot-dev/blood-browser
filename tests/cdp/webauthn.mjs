// node tests/cdp/webauthn.mjs out/blood-browser
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { withPage } from '../platform/browser.mjs';

const sha256 = data => createHash('sha256').update(data).digest();
const origin = 'https://login.example.co.uk';
const rpId = 'example.co.uk';
const invalid = { code: -32602 };

// Never put an unredacted credential in an assertion diff.
function sameCredential(actual, expected) {
  const { privateKey: a, ...fields } = actual;
  const { privateKey: b, ...wanted } = expected;
  assert.ok(a && a === b, 'PKCS#8 keys differ or are missing');
  assert.deepEqual(fields, wanted);
}

const evaluator = page => async (expression, contextId) => {
  const { result, exceptionDetails } = await page('Runtime.evaluate', {
    expression, contextId, returnByValue: true, awaitPromise: true,
  });
  assert.equal(exceptionDetails, undefined, exceptionDetails?.exception?.description);
  return result.value;
};

await withPage('data:text/html,initial', async ({ page, send, sessionId, event, until, log }) => {
  const evaluate = evaluator(page);
  const auth = (method, params) => page('WebAuthn.' + method, params);
  const { targetInfo: { targetId } } = await page('Target.getTargetInfo');
  const { sessionId: other } = await send('Target.attachToTarget', { targetId, flatten: true });
  const options = {
    protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    defaultBackupEligibility: true, defaultBackupState: true,
  };
  // Fulfill locally while exercising the real HTTPS origin and navigation path.
  await page('Fetch.enable', { patterns: [{ urlPattern: origin + '/*' }] });
  const before = log.length;
  const navigation = page('Page.navigate', { url: origin + '/' });
  const { params: { requestId } } = await event('Fetch.requestPaused');
  await page('Fetch.fulfillRequest', {
    requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }],
    body: Buffer.from('<title>Passkeys</title>').toString('base64'),
  });
  await navigation;
  await until((e, i) => i >= before && e.method === 'Page.loadEventFired' && e.sessionId === sessionId, 'HTTPS load');
  await page('Fetch.disable');
  assert.equal(await evaluate('location.origin'), origin);
  const { frameTree } = await page('Page.getFrameTree');
  const { executionContextId: isolated } = await page('Page.createIsolatedWorld', {
    frameId: frameTree.frame.id, worldName: 'before-webauthn',
  });
  assert.equal(await evaluate('typeof PublicKeyCredential', isolated), 'undefined');
  await assert.rejects(auth('addVirtualAuthenticator', { options }), { code: -32000 });
  await auth('enable', { enableUI: false });
  const device = await auth('addVirtualAuthenticator', { options });
  const command = (method, params = {}) => auth(method, { ...device, ...params });
  const events = method => log.filter(e => e.method === 'WebAuthn.' + method);
  const credentials = async () => (await command('getCredentials')).credentials;

  assert.equal(await evaluate('typeof PublicKeyCredential', isolated), 'function');
  await assert.rejects(auth('addVirtualAuthenticator', { options: { ...options, hasPrf: true, transport: 'usb' } }),
    { ...invalid, message: /hasPrf/ });
  await assert.rejects(auth('addVirtualAuthenticator', { options: { protocol: 'u2f', transport: 'hybrid' } }), invalid);
  const checkEvent = (method, expected) => {
    const event = events(method).at(-1);
    assert.equal(event.sessionId, sessionId);
    assert.equal(event.params.authenticatorId, device.authenticatorId);
    sameCredential(event.params.credential, expected);
  };
  assert.equal(await evaluate('PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()'), true);
  assert.equal(await evaluate('PublicKeyCredential.isConditionalMediationAvailable()'), false);
  assert.equal((await evaluate('PublicKeyCredential.getClientCapabilities()')).userVerifyingPlatformAuthenticator, true);
  const helpers = `
    var bytes = b => Array.from(new Uint8Array(b)), challenge = new Uint8Array([1, 2, 255]);
    var register = async alg => {
      const c = await navigator.credentials.create({publicKey:{
        rp:{id:'example.co.uk', name:'Example'}, user:{name:'alice', displayName:'Alice', id:new Uint8Array([255])},
        challenge, pubKeyCredParams:[{type:'public-key',alg}],
        authenticatorSelection:{residentKey:'required',userVerification:'required'}, extensions:{credProps:true}
      }});
      const r = c.response;
      return [c.id, c instanceof PublicKeyCredential, r instanceof AuthenticatorAttestationResponse,
        r.getPublicKeyAlgorithm(), r.getTransports(), c.getClientExtensionResults(), bytes(r.getPublicKey()),
        bytes(r.getAuthenticatorData()), bytes(r.attestationObject), bytes(r.clientDataJSON)];
    };
    var login = async (rpId='example.co.uk', signal, timeout=60000) => {
      const c = await navigator.credentials.get({signal,publicKey:{rpId,challenge,timeout,userVerification:'required'}});
      const r = c.response;
      return [bytes(r.authenticatorData), bytes(r.clientDataJSON), bytes(r.signature), bytes(r.userHandle),
        c instanceof PublicKeyCredential && r instanceof AuthenticatorAssertionResponse, c.getClientExtensionResults()];
    };
    var pending = promise => {
      window.statusText = 'pending';
      promise.then(() => window.statusText = 'done', e => window.statusText = e.name);
    };
    void 0
  `;
  await evaluate(helpers);
  await evaluate(helpers, isolated);
  await command('setAutomaticPresenceSimulation', { enabled: false });
  await evaluate('pending(register(-7))', isolated);
  assert.equal(await evaluate('statusText', isolated), 'pending');
  assert.equal((await credentials()).length, 0);
  assert.equal(events('credentialAdded').length, 0);
  await command('setAutomaticPresenceSimulation', { enabled: true });
  assert.equal(await evaluate('statusText', isolated), 'done');
  const [initial] = await credentials();
  checkEvent('credentialAdded', initial);
  const [replacementId, isCredential, isResponse] = await evaluate('register(-7)', isolated);
  assert.ok(isCredential && isResponse);
  const replaced = await credentials();
  assert.equal(replaced.length, 1);
  assert.notEqual(replaced[0].credentialId, initial.credentialId);
  assert.equal(replaced[0].credentialId, Buffer.from(replacementId, 'base64url').toString('base64'));
  await assert.rejects(command('addCredential', { credential: initial }), { ...invalid, message: /RP and user/ });
  await command('clearCredentials');
  await send('WebAuthn.enable', {}, other);
  await assert.rejects(send('WebAuthn.getCredentials', device, other), invalid);
  assert.equal(await evaluate("login('co.uk').catch(e=>e.name)"), 'SecurityError');
  assert.equal(await evaluate("login('other.co.uk').catch(e=>e.name)"), 'SecurityError');

  // Both ceremonies complete in one evaluation, before CDP drains the queue.
  const notices = start => log.slice(start).filter(e => e.method?.startsWith('WebAuthn.'));
  const asBinary = id => Buffer.from(id, 'base64url').toString('base64');
  const additions = log.length;
  const [[firstId], [secondId]] = await evaluate('Promise.all([register(-7), register(-7)])');
  const [current] = await credentials();
  assert.notEqual(firstId, secondId);
  assert.deepEqual(notices(additions).map(e => [e.sessionId, e.method, e.params.credential.credentialId]), [
    [sessionId, 'WebAuthn.credentialAdded', asBinary(firstId)],
    [sessionId, 'WebAuthn.credentialAdded', asBinary(secondId)],
  ]);
  sameCredential(notices(additions)[1].params.credential, current);
  const assertion = log.length;
  await evaluate('Promise.all([login(), register(-7)])');
  const [latest] = await credentials();
  const pair = notices(assertion);
  assert.deepEqual(pair.map(e => e.method), ['WebAuthn.credentialAsserted', 'WebAuthn.credentialAdded']);
  sameCredential(pair[0].params.credential, { ...current, signCount: current.signCount + 1 });
  sameCredential(pair[1].params.credential, latest);
  await command('clearCredentials');

  for (const alg of [-7, -257]) {
    const [id, instance, response, algorithm, transports, extensions, spki, data, attestation, client] =
      await evaluate(`register(${alg})`);
    assert.ok(instance && response);
    assert.equal(algorithm, alg);
    assert.deepEqual(transports, ['internal']);
    assert.deepEqual(extensions, { credProps: { rk: true } });
    const key = createPublicKey({ key: Buffer.from(spki), type: 'spki', format: 'der' });
    assert.equal(key.asymmetricKeyType, alg === -7 ? 'ec' : 'rsa');
    const raw = Buffer.from(data);
    assert.deepEqual(raw.subarray(0, 32), sha256(rpId));
    assert.equal(raw[32], 0x5d);
    assert.equal(raw.subarray(55, 55 + raw.readUInt16BE(53)).toString('base64url'), id);
    // Compare the complete COSE key with the independently decoded SPKI.
    const jwk = key.export({ format: 'jwk' });
    const hex = s => Buffer.from(s, 'hex');
    const field = s => Buffer.from(s, 'base64url');
    const cose = alg === -7
      ? [hex('a5010203262001215820'), field(jwk.x), hex('225820'), field(jwk.y)]
      : [hex('a401030339010020590100'), field(jwk.n), hex('2143'), field(jwk.e)];
    assert.deepEqual(raw.subarray(55 + raw.readUInt16BE(53)), Buffer.concat(cose));
    const cbor = Buffer.from(attestation);
    const offset = cbor.indexOf('authData') + 8;
    const long = alg === -257;
    assert.equal(cbor[offset], long ? 0x59 : 0x58);
    assert.equal(long ? cbor.readUInt16BE(offset + 1) : cbor[offset + 1], raw.length);
    assert.deepEqual(cbor.subarray(offset + (long ? 3 : 2)), raw);
    assert.deepEqual(JSON.parse(Buffer.from(client)), { type: 'webauthn.create', challenge: 'AQL_', origin, crossOrigin: false });

    const [record] = await credentials();
    const ref = { credentialId: record.credentialId };
    assert.equal(Buffer.from(id, 'base64url').toString('base64'), ref.credentialId);
    assert.equal(record.signCount, raw.readUInt32BE(33));
    assert.equal(record.userHandle, '/w==');
    assert.equal(record.rpId, rpId);
    checkEvent('credentialAdded', record);
    sameCredential((await command('getCredential', ref)).credential, record);
    const checkLogin = async expected => {
      const [authData, json, sig, user, valid, results] = await evaluate('login()');
      assert.ok(valid);
      assert.deepEqual(results, {});
      assert.deepEqual(user, [255]);
      const bytes = Buffer.from(authData);
      assert.deepEqual(bytes.subarray(0, 32), sha256(rpId));
      assert.equal(bytes.readUInt32BE(33), expected);
      assert.equal(JSON.parse(Buffer.from(json)).type, 'webauthn.get');
      assert.ok(verify('sha256', Buffer.concat([bytes, sha256(Buffer.from(json))]), key, Buffer.from(sig)));
    };
    await checkLogin(record.signCount + 1);
    const [updated] = await credentials();
    assert.equal(updated.signCount, record.signCount + 1);
    checkEvent('credentialAsserted', updated);
    await command('removeCredential', ref);
    assert.equal((await credentials()).length, 0);
    await assert.rejects(command('getCredential', ref), invalid);
    assert.equal(await evaluate('login().catch(e=>e.name)'), 'NotAllowedError');

    for (const field of ['credentialId', 'userHandle', 'privateKey', 'largeBlob']) {
      for (const bad of ['-_8=', '+/8', '+/9=', 'AA H/', '!!']) {
        await assert.rejects(command('addCredential', { credential: { ...updated, [field]: bad } }),
          { ...invalid, message: /base64/ });
      }
    }
    await assert.rejects(command('getCredential', { credentialId: '-_8=' }), { ...invalid, message: /base64/ });
    await assert.rejects(command('addCredential', { credential: { ...updated, largeBlob: 'AAH/' } }),
      { ...invalid, message: /Large blobs/ });
    await assert.rejects(command('addCredential', { credential: { ...updated, cmtgKeys: [] } }),
      { ...invalid, message: /cmtgKeys/ });
    const imported = { ...updated, signCount: -1 };
    await command('addCredential', { credential: imported });
    sameCredential((await command('getCredential', ref)).credential, imported);
    await assert.rejects(command('addCredential', { credential: updated }), invalid);
    await assert.rejects(command('setCredentialProperties', { ...ref, activeCmtgKeyIndex: 0 }),
      { ...invalid, message: /activeCmtgKeyIndex/ });
    await checkLogin(0);
    assert.equal((await credentials())[0].signCount, -1);
    await command('setCredentialProperties', { ...ref, backupState: false, signCount: 10 });
    await command('setResponseOverrideBits', { isBadUP: true, isBadUV: true, isBogusSignature: true });
    const [bad, , bogus] = await evaluate('login()');
    assert.equal(bad[32], 8);
    assert.ok(bogus.length && bogus.every(b => b === 0));
    await command('setResponseOverrideBits');
    await checkLogin(12);
    const count = events('credentialAsserted').length;
    await command('setUserVerified', { isUserVerified: false });
    assert.equal(await evaluate('login().catch(e=>e.name)'), 'NotAllowedError');
    await command('setUserVerified', { isUserVerified: true });
    await command('setAutomaticPresenceSimulation', { enabled: false });
    await evaluate('var cancel = new AbortController(); pending(login(undefined, cancel.signal))');
    assert.equal(await evaluate('statusText'), 'pending');
    await evaluate('cancel.abort()');
    assert.equal(await evaluate('statusText'), 'AbortError');
    assert.equal(await evaluate('login(undefined, undefined, 25).catch(e=>e.name)'), 'NotAllowedError');
    await evaluate(`
      var waiting = login();
      pending(waiting);
      challenge[0] = 9;
      void 0
    `);
    await page('HeapProfiler.collectGarbage');
    assert.equal(await evaluate('statusText'), 'pending');
    assert.equal(events('credentialAsserted').length, count);
    assert.equal((await credentials())[0].signCount, 12);
    await command('setAutomaticPresenceSimulation', { enabled: true });
    assert.equal(await evaluate('statusText'), 'done');
    const [savedData, savedClient, savedSignature] = await evaluate('challenge[0] = 1; waiting');
    assert.equal(JSON.parse(Buffer.from(savedClient)).challenge, 'AQL_');
    assert.ok(verify('sha256', Buffer.concat([Buffer.from(savedData), sha256(Buffer.from(savedClient))]),
      key, Buffer.from(savedSignature)));
    assert.equal(events('credentialAsserted').length, count + 1);
    assert.equal((await credentials())[0].signCount, 13);
    await command('clearCredentials');
  }
  assert.ok(log.every(e => e.sessionId !== other || !e.method?.startsWith('WebAuthn.')));

  const { targetId: second } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: peer } = await send('Target.attachToTarget', { targetId: second, flatten: true });
  await send('WebAuthn.enable', {}, peer);
  await assert.rejects(send('WebAuthn.getCredentials', device, peer), invalid);
  const separate = await send('WebAuthn.addVirtualAuthenticator', { options }, peer);
  await assert.rejects(auth('getCredentials', separate), invalid);
  await send('Target.closeTarget', { targetId: second });

  await command('setAutomaticPresenceSimulation', { enabled: false });
  await evaluate('pending(register(-7))');
  await command('removeVirtualAuthenticator');
  assert.equal(await evaluate('statusText'), 'NotAllowedError');
  await assert.rejects(credentials(), invalid);
  const usb = { ...options, transport: 'usb', automaticPresenceSimulation: false };
  const first = await auth('addVirtualAuthenticator', { options: usb });
  const secondUsb = await auth('addVirtualAuthenticator', { options: usb });
  await evaluate('pending(register(-7))');
  assert.equal(await evaluate('statusText'), 'pending');
  await auth('setAutomaticPresenceSimulation', { ...secondUsb, enabled: true });
  assert.equal(await evaluate('statusText'), 'done');
  assert.equal(events('credentialAdded').at(-1).params.authenticatorId, secondUsb.authenticatorId);
  const [saved] = (await auth('getCredentials', secondUsb)).credentials;
  await auth('addCredential', { ...first, credential: saved });

  // Only the first device is verified, and only the second simulates presence.
  await auth('setUserVerified', { ...secondUsb, isUserVerified: false });
  const asserted = events('credentialAsserted').length;
  await evaluate('pending(login())');
  assert.equal(await evaluate('statusText'), 'pending');
  await auth('setUserVerified', { ...secondUsb, isUserVerified: true });
  assert.equal(await evaluate('statusText'), 'done');
  assert.equal(events('credentialAsserted').length, asserted + 1);
  const resumed = events('credentialAsserted').at(-1).params;
  assert.equal(resumed.authenticatorId, secondUsb.authenticatorId);
  sameCredential(resumed.credential, { ...saved, signCount: saved.signCount + 1 });

  await auth('setAutomaticPresenceSimulation', { ...secondUsb, enabled: false });
  await evaluate('pending(login())');
  await auth('removeVirtualAuthenticator', first);
  assert.equal(await evaluate('statusText'), 'pending');
  await auth('setAutomaticPresenceSimulation', { ...secondUsb, enabled: true });
  assert.equal(await evaluate('statusText'), 'done');
  assert.equal(events('credentialAsserted').at(-1).params.authenticatorId, secondUsb.authenticatorId);
  await auth('setAutomaticPresenceSimulation', { ...secondUsb, enabled: false });

  // Removing the last matching registration ends a waiting assertion.
  await evaluate('pending(login())');
  assert.equal(await evaluate('statusText'), 'pending');
  await auth('removeCredential', { ...secondUsb, credentialId: saved.credentialId });
  assert.equal(await evaluate('statusText'), 'NotAllowedError');
  await auth('addCredential', { ...secondUsb, credential: saved });
  await evaluate('pending(login())');
  assert.equal(await evaluate('statusText'), 'pending');
  await auth('clearCredentials', secondUsb);
  assert.equal(await evaluate('statusText'), 'NotAllowedError');

  await evaluate('pending(register(-7))');
  const added = await auth('addVirtualAuthenticator', { options: { ...usb, automaticPresenceSimulation: true } });
  assert.equal(await evaluate('statusText'), 'done');
  assert.equal(events('credentialAdded').at(-1).params.authenticatorId, added.authenticatorId);
  await auth('removeVirtualAuthenticator', added);
  await auth('removeVirtualAuthenticator', secondUsb);

  const owned = await send('WebAuthn.addVirtualAuthenticator', { options }, other);
  await evaluate('register(-7)');
  assert.equal(events('credentialAdded').at(-1).sessionId, other);
  await send('WebAuthn.setAutomaticPresenceSimulation', { ...owned, enabled: false }, other);
  await evaluate('pending(login())');
  await send('Target.detachFromTarget', { sessionId: other });
  assert.equal(await evaluate('statusText'), 'NotAllowedError');
  assert.equal(await evaluate('PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()'), false);
  const last = await auth('addVirtualAuthenticator', { options });
  await evaluate('register(-7)');
  assert.equal(events('credentialAdded').at(-1).sessionId, sessionId);
  await auth('setAutomaticPresenceSimulation', { ...last, enabled: false });
  await evaluate('pending(login())');
  await auth('disable');
  assert.equal(await evaluate('statusText'), 'NotAllowedError');
  assert.equal(await evaluate('typeof PublicKeyCredential'), 'undefined');
  assert.equal(await evaluate('typeof PublicKeyCredential', isolated), 'undefined');
  await auth('enable');
  await assert.rejects(auth('getCredentials', last), invalid);
  await auth('disable');
});

// The cache keeps the original heaps while WebAuthn settings follow the tab.
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'public, max-age=60' });
  res.end('<!doctype html><title>Cache</title>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const local = 'http://localhost:' + server.address().port;
try {
  await withPage(local, async ({ page, until, log }) => {
    const evaluate = evaluator(page);
    const { frameTree } = await page('Page.getFrameTree');
    const sandbox = async () => (await page('Page.createIsolatedWorld', {
      frameId: frameTree.frame.id, worldName: 'cached',
    })).executionContextId;
    const watch = `
      var state = 'idle', seen;
      addEventListener('pageshow', e => {
        if (e.persisted) seen = [typeof PublicKeyCredential, state];
      });
      var start = () => {
        state = 'pending';
        navigator.credentials.create({publicKey:{
          rp:{name:'Local'}, user:{name:'alice', displayName:'Alice', id:new Uint8Array([1])},
          challenge:new Uint8Array([2]), pubKeyCredParams:[{type:'public-key',alg:-7}]
        }}).then(() => state = 'done', e => state = e.name);
        return state;
      };
      typeof PublicKeyCredential
    `;
    assert.equal(await evaluate(watch), 'undefined');
    assert.equal(await evaluate(watch, await sandbox()), 'undefined');
    const start = log.length;
    await page('Page.navigate', { url: local + '/settings' });
    await until((e, i) => i >= start && e.method === 'Page.loadEventFired', 'settings page');
    const { currentIndex, entries } = await page('Page.getNavigationHistory');
    const restore = async index => {
      const cursor = log.length;
      await page('Page.navigateToHistoryEntry', { entryId: entries[index].id });
      await until((e, i) => i >= cursor && e.method === 'Page.frameNavigated' &&
        e.params.type === 'BackForwardCacheRestore', 'cached page');
    };
    await page('WebAuthn.enable');
    const device = await page('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'usb', automaticPresenceSimulation: false },
    });
    await restore(currentIndex - 1);
    assert.deepEqual(await evaluate('seen'), ['function', 'idle']);
    assert.deepEqual(await evaluate('seen', await sandbox()), ['function', 'idle']);
    assert.equal(await evaluate('start()', await sandbox()), 'pending');
    await restore(currentIndex);
    await page('WebAuthn.setAutomaticPresenceSimulation', { ...device, enabled: true });
    await restore(currentIndex - 1);
    assert.deepEqual(await evaluate('seen', await sandbox()), ['function', 'done']);
    await page('WebAuthn.setAutomaticPresenceSimulation', { ...device, enabled: false });
    assert.equal(await evaluate('start()'), 'pending');
    await restore(currentIndex);
    await page('WebAuthn.disable');
    await restore(currentIndex - 1);
    assert.deepEqual(await evaluate('seen'), ['undefined', 'NotAllowedError']);
    assert.deepEqual(await evaluate('seen', await sandbox()), ['undefined', 'done']);
  }, ['--enable-back-forward-cache']);
} finally {
  server.closeAllConnections();
  server.close();
}
console.log('WebAuthn CDP registration, assertion, import, overrides and session events passed (ES256 and RS256)');
