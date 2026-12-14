import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccessHandler} from '../server/access.mjs';

const origin = 'https://brief.example.invalid';
const email = 'student@example.invalid';
const reset = {email, code: '12345678', password: 'synthetic-only-passphrase'};
const account = {id: '44000000-0000-0000-0000-000000000001', email, email_confirmed_at: '2026-12-14'};
function fixture({recipient = account, verify = 200, recovery = 200, logout = 200} = {}) {
  const calls = [];
  const handler = createAccessHandler({
    origin, supabaseUrl: 'https://auth.example.invalid', publicKey: 'test-public',
    fetcher: async (url, options) => {
      const path = url.pathname + url.search;
      const body = options.body && JSON.parse(options.body);
      calls.push({path, body, method: options.method, bearer: options.headers.Authorization});
      if (path === '/auth/v1/recover') return Response.json({}, {status: recovery});
      if (path === '/auth/v1/verify') return Response.json({access_token: 'local-recovery'}, {status: verify});
      if (path === '/auth/v1/user') return Response.json(recipient);
      if (path === '/auth/v1/logout?scope=global') return Response.json({}, {status: logout});
      if (path === '/auth/v1/logout?scope=local') return Response.json({});
      throw Error('Unexpected request');
    },
  });
  const post = (path, body, source = origin) => handler({
    path: '/api/auth/' + path, method: 'POST', body,
    headers: {origin: source, 'content-type': 'application/json', cookie: '__Host-brief_access=other-session'},
  });
  return {calls, post};
}

test('recovery request is non-enumerating and validates its origin', async () => {
  const {post, calls} = fixture();
  const response = await post('recovery', {email});
  assert.equal(response.status, 202);
  assert.deepEqual(response, await fixture({recovery: 400}).post('recovery', {email}));
  assert.equal((await post('recovery', {email}, 'https://wrong.invalid')).status, 403);
  assert.equal((await post('recovery', {email: 'invalid'})).status, 400);
  assert.deepEqual(calls.map(c => c.body), [{email}]);
  assert.equal((await fixture({recovery: 429}).post('recovery', {email})).status, 429);
});

test('rejects invalid input without consuming an OTP, and denies invalid codes', async () => {
  const {post, calls} = fixture({verify: 403});
  for (const body of [{...reset, code: ''}, {...reset, code: 123456}, {...reset, password: 'short'}]) {
    assert.equal((await post('reset', body)).status, 400);
  }
  assert.equal(calls.length, 0);
  assert.equal((await post('reset', reset)).status, 400);
  assert.equal(calls.length, 1);
});

test('reset uses only the verified recovery session and revokes sessions after a change', async () => {
  const {post, calls} = fixture();
  const result = await post('reset', reset);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {passwordChanged: true, providerRevocationConfirmed: true});
  assert.ok(result.cookies.length === 2 && result.cookies.every(cookie => cookie.includes('Max-Age=0')));
  assert.deepEqual(calls.map(c => c.path), ['/auth/v1/verify','/auth/v1/user','/auth/v1/user','/auth/v1/logout?scope=global']);
  assert.deepEqual(calls[0].body, {email, type: 'recovery', token: reset.code});
  assert.equal(calls[2].method, 'PUT');
  assert.deepEqual(calls[2].body, {password: reset.password});
  assert.ok(calls.slice(1).every(c => c.bearer === 'Bearer local-recovery'));
  assert.equal((await fixture({logout: 503}).post('reset', reset)).body.providerRevocationConfirmed, false);
});

test('an unverified identity or a different email cannot be used to change a password', async () => {
  for (const recipient of [{...account, email_confirmed_at: null}, {...account, email: 'another@example.invalid'}]) {
    const {post, calls} = fixture({recipient});
    assert.equal((await post('reset', reset)).status, 400);
    assert.ok(!calls.some(c => c.method === 'PUT'));
    assert.equal(calls.at(-1).path, '/auth/v1/logout?scope=local');
  }
});
