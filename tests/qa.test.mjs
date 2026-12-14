import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRuntime } from '../server/runtime.mjs';
import config from '../public/api/config.js';

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url)));
const expected = {registrationEnabled: false, environment: 'qa', release: manifest.version};

function staticResponse(method) {
  const response = {
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
  };
  config({method}, response);
  return response;
}

test('QA config agrees with the package release in the static and Node handlers', async () => {
  const deployed = staticResponse('GET');
  assert.equal(deployed.code, 200);
  assert.equal(deployed.headers['Cache-Control'], 'no-store');
  assert.deepEqual(deployed.body, expected);
  const local = await createRuntime({})({method: 'GET', path: '/api/config'});
  assert.equal(local.status, 200);
  assert.deepEqual(local.body, expected);
  assert.equal(local.headers['Cache-Control'], 'no-store');
});

test('both QA config handlers reject a write with 405', async () => {
  const deployed = staticResponse('POST');
  assert.equal(deployed.code, 405);
  assert.equal(deployed.headers.Allow, 'GET');
  const response = await createRuntime({})({method: 'POST', path: '/api/config', body: {}});
  assert.equal(response.status, 405);
  assert.equal(response.headers.Allow, 'GET');
  assert.deepEqual(response.body, {error: 'method'});
});

test('the registration adapter cannot start on Vercel, including custom domains', () => {
  const env = {
    BRIEF_DEPLOYMENT: 'production', BRIEF_REGISTRATION_ENABLED: 'true',
    BRIEF_ORG_ID: '11000000-0000-0000-0000-000000000004',
    BRIEF_AUTH_URL: 'https://auth.example.invalid', BRIEF_AUTH_PUBLIC_KEY: 'test-public'
  };
  for (const host of ['vercel.app', 'preview.vercel.app', 'preview.VERCEL.app.']) {
    assert.throws(() => createRuntime({...env, BRIEF_ORIGIN: 'https://' + host}), /QA host/);
  }
  assert.throws(() => createRuntime({...env, VERCEL: '1', BRIEF_ORIGIN: 'https://qa.example.invalid'}), /QA host/);
});

test('HTTP over loopback checks the real QA transport and rejects credentials', async t => {
  const {createApiServer} = await import('../server/http.mjs');
  const server = createApiServer(createRuntime({})).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const root = 'http://127.0.0.1:' + server.address().port;
  const response = await fetch(root + '/api/config');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), expected);

  const post = await fetch(root + '/api/config', {method: 'POST'});
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
  assert.deepEqual(await post.json(), {error: 'method'});

  for (const [body, status] of [['{}', 503], ['{', 400], [' '.repeat(16384) + '{}', 413]]) {
    const blocked = await fetch(root + '/api/auth/signup', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body,
    });
    assert.equal(blocked.status, status);
    assert.equal(blocked.headers.get('cache-control'), 'no-store');
    assert.equal(blocked.headers.has('set-cookie'), false);
    await blocked.text();
  }
});
