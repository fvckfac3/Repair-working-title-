import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { completedProgressCount, createCoupleController, type CoupleRpc } from '../../../apps/mobile/src/features/couple/controller';

const CODE = 'A'.repeat(64);
const fail = (message = 'private server detail') => ({ data: null, error: { message } });
const ok = (data: unknown = null) => ({ data, error: null });
function client(responses: Record<string, unknown> = {}) {
  const rpc = vi.fn(async (name: string, _args?: Record<string, unknown>) => {
    const response = responses[name];
    return typeof response === 'function' ? response() : response ?? ok();
  });
  return rpc;
}
const paired = { my_couple_id: ok('couple-id'), couple_completed_counts: ok([]) };

describe('couple RPC controller with mocked client', () => {
  it('counts only completed known non-assessment activities, ignoring saved data and safety', () => {
    const progress = {
      lesson: { status: 'completed', data: { answer: 'secret' } },
      journal: { status: 'completed', data: { text: 'secret' } },
      active: { status: 'started', data: {} },
      safety: { status: 'completed', data: { result: 'secret' } },
      unknown: { status: 'completed', data: {} },
    };
    const types: Record<string, string> = { lesson: 'lesson', journal: 'journal', active: 'exercise', safety: 'assessment' };
    expect(completedProgressCount(progress, (id) => types[id])).toBe(2);
  });
  it('loads membership without sharing and displays only allowlisted count fields', async () => {
    const rpc = client({ ...paired, couple_completed_counts: ok([
      { owner_id: 'me', completed_count: 2, text: 'never display this' },
      { owner_id: 'them', completed_count: 3, score: 45 },
    ]) });
    const controller = createCoupleController(rpc, 'me');
    expect(rpc).not.toHaveBeenCalled();
    await controller.refresh();
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['my_couple_id', 'couple_completed_counts', 'my_couple_id']);
    expect(controller.getSnapshot().counts).toEqual({ mine: 2, partner: 3 });
    expect(JSON.stringify(controller.getSnapshot())).not.toMatch(/never display|score/);
  });
  it('sends only a consciously chosen integer, and withdraws explicitly', async () => {
    const rpc = client(paired);
    const controller = createCoupleController(rpc, 'me');
    await controller.refresh();
    await controller.share(4, 'couple-id');
    expect(rpc).toHaveBeenCalledWith('share_completed_count', { p_count: 4, p_expected_couple_id: 'couple-id' });
    await controller.share(-1, 'couple-id');
    await controller.share(Number.NaN, 'couple-id');
    expect(rpc.mock.calls.filter(([name]) => name === 'share_completed_count')).toHaveLength(1);
    await controller.withdraw('couple-id');
    expect(rpc).toHaveBeenCalledWith('withdraw_completed_count', { p_expected_couple_id: 'couple-id' });
    expect(controller.getSnapshot().message).toContain('withdrawn');
  });
  it('creates and replaces a code, then revokes outstanding invitations', async () => {
    const rpc = client({ my_couple_id: ok(null), create_pair_invite: ok(CODE) });
    const controller = createCoupleController(rpc, 'me');
    await controller.refresh();
    await controller.createInvite();
    expect(controller.getSnapshot().inviteCode).toBe(CODE);
    await controller.createInvite();
    expect(rpc.mock.calls.filter(([name]) => name === 'create_pair_invite')).toHaveLength(2);
    await controller.revokeInvite();
    expect(rpc).toHaveBeenCalledWith('revoke_pair_invite', undefined);
    expect(controller.getSnapshot().inviteCode).toBeNull();
    expect(controller.getSnapshot().message).toContain('revoked');
  });
  it('does not falsely confirm revocation after an offline error', async () => {
    const rpc = client({ my_couple_id: ok(null), create_pair_invite: ok(CODE), revoke_pair_invite: fail() });
    const controller = createCoupleController(rpc, 'me');
    await controller.refresh();
    await controller.createInvite();
    await controller.revokeInvite();
    expect(controller.getSnapshot()).toMatchObject({ inviteCode: null, message: null, error: expect.any(String) });
  });
  it('validates and accepts a manually entered code and clears the displayed code', async () => {
    let membership: string | null = null;
    const rpc = client({ my_couple_id: () => ok(membership), create_pair_invite: ok(CODE), accept_pair_invite: () => { membership = 'new-couple'; return ok(membership); }, couple_completed_counts: ok([]) });
    const controller = createCoupleController(rpc, 'me');
    await controller.refresh();
    await controller.createInvite();
    expect(await controller.acceptInvite('bad')).toBe(false);
    expect(rpc.mock.calls.some(([name]) => name === 'accept_pair_invite')).toBe(false);
    expect(await controller.acceptInvite(`  ${CODE.toLowerCase()}  `)).toBe(true);
    expect(rpc).toHaveBeenCalledWith('accept_pair_invite', { invite_code: CODE });
    expect(controller.getSnapshot()).toMatchObject({ membership: 'linked', inviteCode: null, counts: { mine: null, partner: null } });
  });
  it('refuses to share, withdraw or unlink if the link changed since it was reviewed', async () => {
    for (const action of ['share', 'withdraw', 'unlink'] as const) {
      let membership = 'original';
      const rpc = client({ my_couple_id: () => ok(membership), couple_completed_counts: ok([]) });
      const controller = createCoupleController(rpc, 'me');
      await controller.refresh();
      membership = 'different';
      if (action === 'share') await controller.share(3, 'original');
      else await controller[action]('original');
      expect(rpc.mock.calls.some(([name]) => ['share_completed_count', 'withdraw_completed_count', 'unlink_couple'].includes(name))).toBe(false);
      expect(controller.getSnapshot()).toMatchObject({ membership: 'unknown', counts: null, error: expect.stringContaining('changed') });
    }
  });
  it('submits the reviewed ID even if the pairing switches after the client precheck', async () => {
    for (const action of ['share', 'withdraw', 'unlink'] as const) {
      let membership = 'original';
      const rpc = vi.fn(async (name: string, _args?: Record<string, unknown>) => {
        if (name === 'my_couple_id') return ok(membership);
        if (name === 'couple_completed_counts') return ok([]);
        // The server observes a new pair between the precheck and the mutation.
        membership = 'new';
        return fail();
      });
      const controller = createCoupleController(rpc, 'me');
      await controller.refresh();
      if (action === 'share') await controller.share(3, 'original');
      else await controller[action]('original');
      const name = action === 'share' ? 'share_completed_count' : action === 'withdraw' ? 'withdraw_completed_count' : 'unlink_couple';
      const args = action === 'share' ? { p_count: 3, p_expected_couple_id: 'original' } : { p_expected_couple_id: 'original' };
      expect(rpc).toHaveBeenCalledWith(name, args);
      expect(controller.getSnapshot()).toMatchObject({ membership: 'unknown', coupleId: null, counts: null });
    }
  });
  it('does not leak error text or code on failure and requires refresh after uncertain mutations', async () => {
    const rpc = client({ my_couple_id: ok(null), accept_pair_invite: fail(`secret ${CODE}`) });
    const controller = createCoupleController(rpc, 'me');
    await controller.refresh();
    await controller.acceptInvite(CODE);
    expect(controller.getSnapshot().membership).toBe('unknown');
    expect(controller.getSnapshot().error).toMatch(/connection/);
    expect(JSON.stringify(controller.getSnapshot())).not.toContain(CODE);
    expect(JSON.stringify(controller.getSnapshot())).not.toContain('secret');
  });
  it('fails closed when count responses are malformed or when offline', async () => {
    const rpc = client({ ...paired, couple_completed_counts: ok([{ owner_id: 'me', completed_count: '2' }]) });
    const controller = createCoupleController(rpc, 'me');
    await controller.refresh();
    expect(controller.getSnapshot()).toMatchObject({ membership: 'linked', counts: null, countsUnavailable: true });
    const offline = createCoupleController(async () => { throw new Error('sensitive network error'); }, 'me');
    await offline.refresh();
    expect(offline.getSnapshot()).toMatchObject({ membership: 'unknown', busy: false, counts: null });
    expect(offline.getSnapshot().error).not.toContain('sensitive');
  });
  it('immediately clears counts when unlinking and does not retain them after failure', async () => {
    let resolveUnlink!: (value: ReturnType<typeof ok>) => void;
    const waiting = new Promise<ReturnType<typeof ok>>((resolve) => { resolveUnlink = resolve; });
    const rpc: CoupleRpc = async (name) => name === 'my_couple_id' ? ok('link') : name === 'couple_completed_counts' ? ok([{ owner_id: 'them', completed_count: 8 }]) : waiting;
    const controller = createCoupleController(rpc, 'me');
    await controller.refresh();
    expect(controller.getSnapshot().counts?.partner).toBe(8);
    const pending = controller.unlink('link');
    expect(controller.getSnapshot()).toMatchObject({ membership: 'unknown', counts: null, inviteCode: null, busy: true });
    resolveUnlink(ok());
    await pending;
    expect(controller.getSnapshot()).toMatchObject({ membership: 'unlinked', counts: null, busy: false });

    const broken = createCoupleController(client({ ...paired, unlink_couple: fail() }), 'me');
    await broken.refresh();
    await broken.unlink('couple-id');
    expect(broken.getSnapshot()).toMatchObject({ membership: 'unknown', counts: null, error: expect.any(String) });
  });
  it('ignores stale account responses and does not start a second RPC after disposal', async () => {
    let resolveId!: (value: ReturnType<typeof ok>) => void;
    const waiting = new Promise<ReturnType<typeof ok>>((resolve) => { resolveId = resolve; });
    const rpc = vi.fn(() => waiting);
    const controller = createCoupleController(rpc, 'old-account');
    const pending = controller.refresh();
    controller.dispose();
    resolveId(ok('old-link'));
    await pending;
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot()).toMatchObject({ membership: 'unknown', counts: null, inviteCode: null });
  });
});

interface Node { type: string | ((props: Record<string, unknown>) => unknown); props: Record<string, unknown> }
/** Render the real dashboard with lightweight React/UI stubs, preserving hook state across renders. */
function dashboardHarness(controller: ReturnType<typeof createCoupleController>, localCount = 3) {
  let slot = 0;
  const state: unknown[] = [];
  const jsx = (type: Node['type'], props: Node['props']) => ({ type, props: props ?? {} });
  const modules: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    react: {
      useState: (initial: unknown) => { const i = slot++; if (!(i in state)) state[i] = initial; return [state[i], (next: unknown) => { state[i] = next; }]; },
      useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(), useEffect: () => {},
    },
    'expo-router': { router: { push: vi.fn() } },
    '@/components/themed-text': { ThemedText: 'ThemedText' },
    '@/components/ui': { Screen: 'Screen', Card: 'Card', Input: 'Input', Button: 'Button', Section: 'Section' },
    '@/content': {}, '@/auth/context': {}, '@/state/access': {}, '@/state/store': {},
    './controller': { completedProgressCount, createCoupleController, MAX_SHARED_COUNT: 100000 },
  };
  const source = readFileSync(resolve(process.cwd(), 'apps/mobile/src/features/couple/screen.tsx'), 'utf8') + '\nexport { CoupleDashboard };\n';
  const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports: { CoupleDashboard?: (props: unknown) => unknown } = {};
  runInNewContext(javascript, { exports, __DEV__: true, require: (name: string) => {
    if (!(name in modules)) throw new Error(`Unexpected import ${name}`);
    return modules[name];
  } });
  const visit = (value: unknown): Node[] => {
    if (Array.isArray(value)) return value.flatMap(visit);
    if (!value || typeof value !== 'object' || !('type' in value) || !('props' in value)) return [];
    const node = value as Node;
    return typeof node.type === 'function' ? visit(node.type(node.props)) : [node, ...visit(node.props.children)];
  };
  return (nextLocalCount = localCount) => { slot = 0; return visit(exports.CoupleDashboard!({ controller, localCount: nextLocalCount, writeError: false })); };
}
function button(nodes: Node[], label: string) {
  const node = nodes.find((n) => n.type === 'Button' && n.props.label === label);
  if (!node) throw new Error(`Missing button: ${label}`);
  return node.props.onPress as () => void;
}
function entryHarness(development: boolean, safetyMode: boolean, status: string, storageStatus = 'ready') {
  const jsx = (type: Node['type'], props: Node['props']) => ({ type, props: props ?? {} });
  const state = { hydrated: true, safetyScreenDone: true, safetyMode };
  const modules: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    react: { useState: () => {}, useSyncExternalStore: () => {}, useEffect: () => {} },
    'expo-router': { router: { push: vi.fn() } },
    '@/components/themed-text': { ThemedText: 'ThemedText' },
    '@/components/ui': { Screen: 'Screen', Card: 'Card', Input: 'Input', Button: 'Button', Section: 'Section' },
    '@/content': {},
    '@/auth/context': { useAuth: () => ({ status, user: null, client: null }) },
    '@/state/access': { canAccessNormalContent: (dev: boolean, s: typeof state) => dev && s.hydrated && s.safetyScreenDone && !s.safetyMode },
    '@/state/store': { useStore: () => ({ state, storageStatus }) },
    './controller': { completedProgressCount, createCoupleController, MAX_SHARED_COUNT: 100000 },
  };
  const source = readFileSync(resolve(process.cwd(), 'apps/mobile/src/features/couple/screen.tsx'), 'utf8');
  const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports: { CoupleScreen?: () => unknown } = {};
  runInNewContext(javascript, { exports, __DEV__: development, require: (name: string) => {
    if (!(name in modules)) throw new Error(`Unexpected import ${name}`);
    return modules[name];
  } });
  const visit = (value: unknown): Node[] => {
    if (Array.isArray(value)) return value.flatMap(visit);
    if (!value || typeof value !== 'object' || !('type' in value) || !('props' in value)) return [];
    const node = value as Node;
    return typeof node.type === 'function' ? visit(node.type(node.props)) : [node, ...visit(node.props.children)];
  };
  return visit(exports.CoupleScreen!());
}
describe('couple dashboard controls', () => {
  it('requires sign-in and keeps support available without bypassing release or safety gates', () => {
    const signedOut = entryHarness(true, false, 'signed-out');
    expect(signedOut.some((node) => node.props.label === 'Sign in')).toBe(true);
    expect(signedOut.some((node) => node.props.label === 'Safety & Support')).toBe(true);
    for (const nodes of [entryHarness(false, false, 'signed-out'), entryHarness(true, true, 'signed-out'), entryHarness(true, false, 'signed-out', 'read-error')]) {
      expect(nodes.some((node) => node.props.label === 'Sign in')).toBe(false);
      expect(nodes.some((node) => node.props.label === 'Safety & Support')).toBe(true);
    }
  });
  it('requires separate review and confirmation before sharing or unlinking', async () => {
    const rpc = client(paired);
    const controller = createCoupleController(rpc, 'me');
    await controller.refresh();
    const render = dashboardHarness(controller);
    let nodes = render();
    expect(nodes.some((node) => node.props.label === 'Confirm share count')).toBe(false);
    button(nodes, 'Review sharing this count')();
    nodes = render();
    expect(rpc.mock.calls.some(([name]) => name === 'share_completed_count')).toBe(false);
    button(nodes, 'Cancel sharing')();
    expect(render().some((node) => node.props.label === 'Confirm share count')).toBe(false);
    button(render(), 'Review sharing this count')();
    button(render(7), 'Confirm share count')();
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledWith('share_completed_count', { p_count: 3, p_expected_couple_id: 'couple-id' }));
    await vi.waitFor(() => expect(controller.getSnapshot().busy).toBe(false));
    nodes = render();
    expect(nodes.some((node) => node.props.label === 'Confirm unlink')).toBe(false);
    button(nodes, 'Review unlinking')();
    expect(rpc.mock.calls.some(([name]) => name === 'unlink_couple')).toBe(false);
    button(render(), 'Keep accounts linked')();
    expect(render().some((node) => node.props.label === 'Confirm unlink')).toBe(false);
    button(render(), 'Review unlinking')();
    button(render(), 'Confirm unlink')();
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledWith('unlink_couple', { p_expected_couple_id: 'couple-id' }));
  });
  it('never carries review or a previously rendered withdrawal over to a new link', async () => {
    let membership = 'reviewed-link';
    const rpc = client({ my_couple_id: () => ok(membership), couple_completed_counts: ok([]) });
    const controller = createCoupleController(rpc, 'me');
    await controller.refresh();
    const render = dashboardHarness(controller);
    button(render(), 'Review sharing this count')();
    button(render(), 'Review unlinking')();
    const staleShare = button(render(), 'Confirm share count');
    const staleUnlink = button(render(), 'Confirm unlink');
    const staleWithdraw = button(render(), 'Withdraw my shared count');
    membership = 'new-link';
    await controller.refresh();
    expect(render().some((node) => node.props.label === 'Confirm share count' || node.props.label === 'Confirm unlink')).toBe(false);
    staleShare(); staleUnlink(); staleWithdraw();
    expect(rpc.mock.calls.some(([name]) => ['share_completed_count', 'withdraw_completed_count', 'unlink_couple'].includes(name))).toBe(false);
    button(render(), 'Withdraw my shared count')();
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledWith('withdraw_completed_count', { p_expected_couple_id: 'new-link' }));
  });
  it('offers support and revokes an outstanding invitation only when requested', async () => {
    const rpc = client({ my_couple_id: ok(null) });
    const controller = createCoupleController(rpc, 'me');
    await controller.refresh();
    const nodes = dashboardHarness(controller)();
    expect(nodes.some((node) => node.props.label === 'Safety & Support')).toBe(true);
    expect(rpc.mock.calls.some(([name]) => name === 'revoke_pair_invite')).toBe(false);
    button(nodes, 'Revoke outstanding invitation')();
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledWith('revoke_pair_invite', undefined));
  });
});
