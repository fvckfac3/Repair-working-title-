// No client-provided user id is accepted. Authentication is verified by the
// Auth server before any JWT claim is used. This module is dependency-injected
// so the security decisions can also be tested without a hosted project.
const MAX_BODY_BYTES = 1024;
const MAX_TOKEN_CHARS = 8192;
const MAX_PASSWORD_AGE_SECONDS = 300;

function reply(status, message) {
  return new Response(JSON.stringify({ message }), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

async function readSmallBody(request) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new Error('body too large');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

// Only use after auth.getUser(token) confirms this exact token with the server.
function hasRecentPasswordAuth(token, verifiedUserId, nowSeconds) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every(p => /^[A-Za-z0-9_-]+$/.test(p))) return false;
    const payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '=')));
    if (claims.sub !== verifiedUserId || !Array.isArray(claims.amr)) return false;
    return claims.amr.some(entry => entry && entry.method === 'password' &&
      Number.isSafeInteger(entry.timestamp) && entry.timestamp >= nowSeconds - MAX_PASSWORD_AGE_SECONDS &&
      entry.timestamp <= nowSeconds + 30);
  } catch { return false; }
}

export function createDeleteAccountHandler({ enabled, createAdminClient, now = () => Date.now() }) {
  return async function handleDeleteAccount(request) {
    if (!enabled) return reply(503, 'Account deletion is not enabled. Contact support.');
    if (request.method !== 'POST') return reply(405, 'POST required.');
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
      return reply(415, 'JSON required.');
    }
    const bearer = /^Bearer ([A-Za-z0-9_.-]+)$/i.exec(request.headers.get('authorization') || '');
    if (!bearer || bearer[1].length > MAX_TOKEN_CHARS) return reply(401, 'Authentication required.');
    let body;
    try { body = JSON.parse(await readSmallBody(request)); }
    catch { return reply(400, 'Invalid request.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).length !== 1 || body.confirm !== 'DELETE') {
      return reply(400, 'Explicit confirmation required.');
    }
    try {
      const admin = createAdminClient();
      const { data, error } = await admin.auth.getUser(bearer[1]);
      const userId = data?.user?.id;
      if (error || typeof userId !== 'string' || !userId) return reply(401, 'Authentication required.');
      if (!hasRecentPasswordAuth(bearer[1], userId, Math.floor(now() / 1000))) {
        return reply(403, 'A fresh password sign-in within five minutes is required.');
      }
      // This server-only RPC atomically unlinks, blocks old JWTs, and cleans up
      // non-cascading references. It is safe to retry if this request fails.
      const prepared = await admin.rpc('prepare_account_deletion', { p_user_id: userId });
      if (prepared.error) return reply(503, 'Could not prepare deletion. Retry or contact support.');
      const deleted = await admin.auth.admin.deleteUser(userId, false);
      if (deleted.error) {
        return reply(503, 'Could not confirm deletion. Account access is blocked; retry or contact support.');
      }
      return reply(200, 'Account deleted.');
    } catch {
      // The RPC or Auth request may have timed out after commit. Never claim a
      // successful deletion unless Auth confirmed it, and do not log secrets.
      return reply(503, 'Could not confirm deletion. Retry or contact support.');
    }
  };
}
