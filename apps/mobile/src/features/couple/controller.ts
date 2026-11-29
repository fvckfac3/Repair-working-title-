/** Only the RPC surface needed here; results and errors are intentionally opaque. */
export type CoupleRpc = (name: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;
export interface SharedCounts { mine: number | null; partner: number | null }
export interface CoupleSnapshot {
  membership: 'unknown' | 'unlinked' | 'linked';
  coupleId: string | null;
  busy: boolean;
  inviteCode: string | null;
  counts: SharedCounts | null;
  countsUnavailable: boolean;
  message: string | null;
  error: string | null;
}
const initial = (): CoupleSnapshot => ({ membership: 'unknown', coupleId: null, busy: false, inviteCode: null, counts: null, countsUnavailable: false, message: null, error: null });
const GENERIC_ERROR = 'Could not confirm that action. Check your connection and refresh before trying again.';
const COUNT_ERROR = 'Shared counts could not be loaded. Check your connection and refresh.';
export const MAX_SHARED_COUNT = 100000;
const validCode = (value: string) => /^[0-9a-f]{64}$/i.test(value);

/** Count progress entries, not their payloads. Assessments and unknown entries are excluded. */
export function completedProgressCount(
  progress: Record<string, { status: string }>,
  activityType: (id: string) => string | undefined,
): number {
  return Object.entries(progress).filter(([id, item]) =>
    item?.status === 'completed' && ['lesson', 'exercise', 'conversation', 'journal', 'ritual'].includes(activityType(id) ?? ''),
  ).length;
}
function parseCounts(data: unknown, userId: string): SharedCounts | null {
  if (!Array.isArray(data) || data.length > 2) return null;
  const result: SharedCounts = { mine: null, partner: null };
  const seen = new Set<string>();
  for (const row of data) {
    if (!row || typeof row !== 'object' || typeof row.owner_id !== 'string' || !row.owner_id ||
      !Number.isInteger(row.completed_count) || row.completed_count < 0 || row.completed_count > MAX_SHARED_COUNT || seen.has(row.owner_id)) return null;
    seen.add(row.owner_id);
    if (row.owner_id === userId) result.mine = row.completed_count;
    else {
      if (result.partner !== null) return null;
      result.partner = row.completed_count;
    }
  }
  return result;
}

/** No cache or persistence: a controller belongs to exactly one authenticated account and screen. */
export function createCoupleController(rpc: CoupleRpc, userId: string) {
  let snapshot = initial();
  let disposed = false;
  let generation = 0;
  let knownCoupleId: string | null = null;
  const listeners = new Set<() => void>();
  const update = (patch: Partial<CoupleSnapshot>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...patch };
    listeners.forEach((listener) => listener());
  };
  const call = async (name: string, args?: Record<string, unknown>) => {
    const result = await rpc(name, args);
    if (result.error) throw new Error('RPC failed'); // Never surface or log provider errors or arguments.
    return result.data;
  };
  const begin = () => {
    if (disposed || snapshot.busy) return null;
    const token = ++generation;
    update({ busy: true, message: null, error: null });
    return token;
  };
  const active = (token: number) => !disposed && generation === token;
  const stillSameLink = async (token: number, expectedId = knownCoupleId) => {
    const id = await call('my_couple_id');
    if (!active(token)) return false;
    if (!expectedId || knownCoupleId !== expectedId || id !== expectedId) {
      knownCoupleId = null;
      update({ membership: 'unknown', coupleId: null, counts: null, countsUnavailable: false, error: 'Link status may have changed. Refresh before continuing.' });
      return false;
    }
    return true;
  };
  const loadCounts = async (token: number) => {
    try {
      const data = await call('couple_completed_counts');
      if (!active(token)) return;
      if (!await stillSameLink(token)) return;
      const counts = parseCounts(data, userId);
      if (!counts) throw new Error('Invalid count response');
      update({ counts, countsUnavailable: false });
    } catch {
      if (active(token)) update({ counts: null, countsUnavailable: true, error: COUNT_ERROR });
    }
  };
  const refresh = async () => {
    const token = begin();
    if (token === null) return;
    // Never continue showing a stale partner's data while membership is checked.
    knownCoupleId = null;
    update({ membership: 'unknown', coupleId: null, counts: null, countsUnavailable: false });
    try {
      const id = await call('my_couple_id');
      if (!active(token)) return;
      if (id !== null && (typeof id !== 'string' || !id)) throw new Error('Invalid membership response');
      if (id === null) update({ membership: 'unlinked' });
      else {
        knownCoupleId = id;
        update({ membership: 'linked', coupleId: id, inviteCode: null });
        await loadCounts(token);
      }
    } catch {
      if (active(token)) update({ membership: 'unknown', counts: null, error: GENERIC_ERROR });
    } finally {
      if (active(token)) update({ busy: false });
    }
  };
  const createInvite = async () => {
    if (snapshot.membership !== 'unlinked') return;
    const token = begin();
    if (token === null) return;
    // A replacement can revoke the previous code even if its response is lost.
    update({ inviteCode: null });
    try {
      const code = await call('create_pair_invite');
      if (!active(token)) return;
      if (typeof code !== 'string' || !validCode(code)) throw new Error('Invalid invitation response');
      update({ inviteCode: code, message: 'Invitation created. Share the code privately only if you choose to.' });
    } catch {
      if (active(token)) update({ error: GENERIC_ERROR });
    } finally {
      if (active(token)) update({ busy: false });
    }
  };
  const revokeInvite = async () => {
    if (snapshot.membership !== 'unlinked') return;
    const token = begin();
    if (token === null) return;
    // Do not show a code that may have been revoked even if the response is lost.
    update({ inviteCode: null });
    try {
      await call('revoke_pair_invite');
      if (active(token)) update({ message: 'Any outstanding invitations from this account were revoked.' });
    } catch {
      if (active(token)) update({ error: GENERIC_ERROR });
    } finally {
      if (active(token)) update({ busy: false });
    }
  };
  const acceptInvite = async (value: string) => {
    if (snapshot.membership !== 'unlinked') return false;
    const code = value.trim();
    if (!validCode(code)) {
      update({ error: 'Enter the complete 64-character invitation code.' });
      return false;
    }
    const token = begin();
    if (token === null) return false;
    try {
      const id = await call('accept_pair_invite', { invite_code: code.toUpperCase() });
      if (!active(token)) return false;
      if (typeof id !== 'string' || !id) throw new Error('Invalid membership response');
      knownCoupleId = id;
      update({ membership: 'linked', coupleId: id, inviteCode: null, counts: null, message: 'Accounts linked. Nothing has been shared automatically.' });
      await loadCounts(token);
      return active(token);
    } catch {
      if (active(token)) { knownCoupleId = null; update({ membership: 'unknown', coupleId: null, inviteCode: null, counts: null, error: GENERIC_ERROR }); }
      return false;
    } finally {
      if (active(token)) update({ busy: false });
    }
  };
  const share = async (count: number, expectedCoupleId: string) => {
    if (snapshot.membership !== 'linked' || !expectedCoupleId || expectedCoupleId !== knownCoupleId || !Number.isInteger(count) || count < 0 || count > MAX_SHARED_COUNT) return;
    const token = begin();
    if (token === null) return;
    update({ counts: null });
    try {
      if (!await stillSameLink(token, expectedCoupleId)) return;
      await call('share_completed_count', { p_count: count, p_expected_couple_id: expectedCoupleId });
      if (!active(token)) return;
      update({ message: 'Count shared. It will not update unless you choose to share again.' });
      await loadCounts(token);
    } catch {
      if (active(token)) { knownCoupleId = null; update({ membership: 'unknown', coupleId: null, counts: null, countsUnavailable: true, error: GENERIC_ERROR }); }
    } finally {
      if (active(token)) update({ busy: false });
    }
  };
  const withdraw = async (expectedCoupleId: string) => {
    if (snapshot.membership !== 'linked' || !expectedCoupleId || expectedCoupleId !== knownCoupleId) return;
    const token = begin();
    if (token === null) return;
    update({ counts: null });
    try {
      if (!await stillSameLink(token, expectedCoupleId)) return;
      await call('withdraw_completed_count', { p_expected_couple_id: expectedCoupleId });
      if (!active(token)) return;
      update({ message: 'Your shared count was withdrawn. Copies already seen or saved may remain.' });
      await loadCounts(token);
    } catch {
      if (active(token)) { knownCoupleId = null; update({ membership: 'unknown', coupleId: null, counts: null, countsUnavailable: true, error: GENERIC_ERROR }); }
    } finally {
      if (active(token)) update({ busy: false });
    }
  };
  const unlink = async (expectedCoupleId: string) => {
    if (snapshot.membership !== 'linked' || !expectedCoupleId || expectedCoupleId !== knownCoupleId) return;
    const token = begin();
    if (token === null) return;
    update({ membership: 'unknown', coupleId: null, inviteCode: null, counts: null, countsUnavailable: false });
    try {
      if (!await stillSameLink(token, expectedCoupleId)) return;
      await call('unlink_couple', { p_expected_couple_id: expectedCoupleId });
      if (!active(token)) return;
      knownCoupleId = null;
      update({ membership: 'unlinked', message: 'Accounts unlinked. Previously seen or saved information may remain with the other person.' });
    } catch {
      if (active(token)) { knownCoupleId = null; update({ error: GENERIC_ERROR }); }
    } finally {
      if (active(token)) update({ busy: false });
    }
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    refresh, createInvite, revokeInvite, acceptInvite, share, withdraw, unlink,
    dispose: () => { disposed = true; generation++; knownCoupleId = null; snapshot = initial(); listeners.clear(); },
  };
}
