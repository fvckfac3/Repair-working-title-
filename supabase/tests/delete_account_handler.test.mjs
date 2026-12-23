import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDeleteAccountHandler } from '../functions/delete-account/handler.mjs';

const id = '00000000-0000-0000-0000-000000000001';
const now = 1800000000;
const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
const token = (payload = { sub: id, amr: [{ method: 'password', timestamp: now - 10 }] }) =>
  `${enc({ alg: 'HS256' })}.${enc(payload)}.sig`;
const request = (jwt = token(), body = { confirm: 'DELETE' }) => new Request('https://example.invalid', {
  method: 'POST', headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
});
function mock(options = {}) {
  const calls = [];
  const admin = {
    auth: {
      async getUser(t) { calls.push(['verify', t]); return options.invalid ? { data: {}, error: {} } : { data: { user: { id } }, error: null }; },
      admin: { async deleteUser(...args) { calls.push(['delete', ...args]); return { error: options.deleteFails ? {} : null }; } },
    },
    async rpc(...args) { calls.push(['rpc', ...args]); return { error: options.prepareFails ? {} : null }; },
  };
  const handle = createDeleteAccountHandler({ enabled: options.enabled !== false, createAdminClient: () => admin, now: () => now * 1000 });
  return { calls, handle };
}

test('disabled by default deployment gate makes no calls', async () => {
  const m = mock({ enabled: false });
  assert.equal((await m.handle(request())).status, 503); assert.equal(m.calls.length, 0);
});
test('only verified subject, never client input, drives hard deletion after cleanup', async () => {
  const m = mock(); assert.equal((await m.handle(request())).status, 200);
  assert.deepEqual(m.calls.map(c => c[0]), ['verify', 'rpc', 'delete']);
  assert.deepEqual(m.calls[1], ['rpc', 'prepare_account_deletion', { p_user_id: id }]);
  assert.deepEqual(m.calls[2], ['delete', id, false]);
});
test('unverified, altered subject, missing, stale, future or unsupported auth fail closed', async () => {
  for (const p of [
    { sub: 'attacker', amr: [{ method: 'password', timestamp: now }] },
    { sub: id }, { sub: id, iat: now, amr: [{ method: 'password', timestamp: now - 301 }] },
    { sub: id, amr: [{ method: 'password', timestamp: now + 31 }] },
    { sub: id, amr: [{ method: 'otp', timestamp: now }] },
    { sub: id, amr: [{ method: 'password', timestamp: String(now) }] },
  ]) {
    const m = mock(); assert.equal((await m.handle(request(token(p)))).status, 403); assert.deepEqual(m.calls.map(c => c[0]), ['verify']);
  }
  const m = mock({ invalid: true }); assert.equal((await m.handle(request())).status, 401);
  assert.deepEqual(m.calls.map(c => c[0]), ['verify']);
});
test('explicit confirmation required and arbitrary user id is rejected', async () => {
  for (const body of [{}, { confirm: 'DELETE', user_id: id }, { confirm: true }, null]) {
    const m = mock(); assert.equal((await m.handle(request(token(), body))).status, 400); assert.equal(m.calls.length, 0);
  }
});
test('preparation failure does not call Auth deletion', async () => {
  const m = mock({ prepareFails: true }); assert.equal((await m.handle(request())).status, 503);
  assert.deepEqual(m.calls.map(c => c[0]), ['verify', 'rpc']);
});
test('Auth failure is not reported as success; preparation remains committed', async () => {
  const m = mock({ deleteFails: true }); const res = await m.handle(request());
  assert.equal(res.status, 503); assert.match((await res.json()).message, /blocked/);
  assert.deepEqual(m.calls.map(c => c[0]), ['verify', 'rpc', 'delete']);
});
test('large body and unsupported method are rejected before any calls', async () => {
  const m = mock();
  assert.equal((await m.handle(request(token(), { confirm: 'DELETE', junk: 'x'.repeat(2000) }))).status, 400);
  assert.equal((await m.handle(new Request('https://example.invalid', { method: 'GET' }))).status, 405);
  assert.equal(m.calls.length, 0);
});
