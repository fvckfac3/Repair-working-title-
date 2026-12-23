import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import { content, safetyScreen } from '../../../apps/mobile/src/content';
import { aggregateInsights } from '../../../apps/mobile/src/features/insights/aggregate';
import { rootNavigationAccess, type AccessStorageStatus } from '../../../apps/mobile/src/state/access';
import { initialState, type AppState, type Checkin, type JournalEntry, type StoredResult } from '../../../apps/mobile/src/state/model';

const lesson = content.activities.find((a) => a.type === 'lesson')!;
const anotherActivity = content.activities.find((a) => a.type === 'exercise')!;
const assessment = content.activities.find((a) => a.type === 'assessment' && a.kind === 'standard')!;
const state = (): AppState => ({ ...initialState, hydrated: true, safetyScreenDone: true, results: {}, progress: {}, checkins: [], journal: [] });
const checkin = (createdAt: string, kind: 'daily' | 'weekly' = 'daily'): Checkin => ({ id: createdAt, kind, createdAt, answers: { note: 'private note', mood: 4 } });
const journal = (createdAt: string): JournalEntry => ({ id: createdAt, activityId: 'x', prompt: 'private prompt', text: 'private journal text', createdAt, visibility: 'private' });
const result = (id: string, flags: string[] = [], complete = true): StoredResult => ({
  takenAt: '2026-03-04T00:00:00.000Z', visibility: 'private',
  result: { assessmentId: id, complete, flags, subscales: [], recommendations: [], overall: 99, band: null, suggestTherapist: false },
});

describe('personal insights aggregation', () => {
  it('returns a truthful empty summary', () => {
    expect(aggregateInsights(state(), content.activities, new Date(2026, 2, 9, 12))).toEqual({
      checkins: 0, dailyCheckins: 0, weeklyCheckins: 0, journalEntries: 0,
      activitiesCompleted: 0, activitiesStarted: 0, reflectionEntries: 0, recentDays: [],
    });
  });

  it('counts snapshot records without returning private answers, flags, scores, IDs, or text', () => {
    const data = state();
    data.checkins = [checkin('2026-03-05T10:00:00.000Z'), checkin('bad-date', 'weekly')];
    data.journal = [journal('2026-03-05T11:00:00.000Z')];
    data.progress = {
      [lesson.id]: { status: 'completed', data: { answer: 'sensitive answer' }, updatedAt: '2026-03-05T10:00:00.000Z', completedAt: '2026-03-05T10:00:00.000Z' },
      [anotherActivity.id]: { status: 'started', data: {}, updatedAt: '2026-03-05T10:00:00.000Z' },
      'unknown-old-id': { status: 'completed', data: {}, updatedAt: '2026-03-05T10:00:00.000Z', completedAt: '2026-03-05T10:00:00.000Z' },
      [safetyScreen.id]: { status: 'completed', data: {}, updatedAt: '2026-03-05T10:00:00.000Z', completedAt: '2026-03-05T10:00:00.000Z' },
    };
    data.results = {
      [assessment.id]: [result(assessment.id), result(assessment.id, [], false), result(assessment.id, ['sensitive flag']), result(safetyScreen.id)],
      [safetyScreen.id]: [result(safetyScreen.id)],
      unknown: [result('unknown')],
    };
    const before = JSON.stringify(data);
    const output = aggregateInsights(data, content.activities, new Date('2026-03-09T12:00:00.000Z'));
    expect(output).toMatchObject({ checkins: 2, dailyCheckins: 1, weeklyCheckins: 1, journalEntries: 1, activitiesCompleted: 1, activitiesStarted: 1, reflectionEntries: 2 });
    expect(output.recentDays.reduce((n, day) => n + day.checkins + day.journalEntries + day.activityCompletions, 0)).toBe(3);
    expect(JSON.stringify(data)).toBe(before);
    const exposed = JSON.stringify(output);
    for (const secret of ['private note', 'private prompt', 'private journal text', 'sensitive answer', 'sensitive flag', lesson.id, assessment.id, safetyScreen.id, '99']) expect(exposed).not.toContain(secret);
  });

  it('uses seven local calendar days through now, including DST and explicit offsets', () => {
    const previousTz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      const data = state();
      data.checkins = [
        checkin('2026-03-03T05:00:00.000Z'), // first day's local midnight
        checkin('2026-03-08T00:30:00-05:00'), // before DST jump
        checkin('2026-03-09T15:59:00.000Z'), // 11:59 local, before now
        checkin('2026-03-03T04:59:59.000Z'), // too old locally
        checkin('2026-03-09T16:01:00.000Z'), // future
        checkin('2026-02-30T12:00:00.000Z'), // invalid calendar date
        checkin('2026-03-08T25:00:00.000Z'),
        checkin('2026-03-08T10:00:00'), // missing time zone
        checkin('not a date'),
      ];
      data.progress = { [lesson.id]: { status: 'completed', data: {}, updatedAt: '2026-03-08T10:00:00.000Z' } };
      const output = aggregateInsights(data, content.activities, new Date('2026-03-09T16:00:00.000Z'));
      expect(output.checkins).toBe(9); // totals include undated and out-of-window records
      expect(output.activitiesCompleted).toBe(1);
      expect(output.recentDays.map(({ day, checkins, activityCompletions }) => ({ day, checkins, activityCompletions }))).toEqual([
        { day: '2026-03-09', checkins: 1, activityCompletions: 0 },
        { day: '2026-03-08', checkins: 1, activityCompletions: 0 },
        { day: '2026-03-03', checkins: 1, activityCompletions: 0 },
      ]);
    } finally {
      if (previousTz === undefined) delete process.env.TZ; else process.env.TZ = previousTz;
    }
  });

  it('requires a valid reference time', () => {
    expect(() => aggregateInsights(state(), content.activities, new Date('bad'))).toThrow(RangeError);
  });
});

interface Node { type: string | ((props: Record<string, unknown>) => unknown); props: Record<string, unknown> }
function routeNodes(snapshot: AppState, status: AccessStorageStatus, development: boolean) {
  const push = vi.fn(), replace = vi.fn(), retry = vi.fn();
  const jsx = (type: Node['type'], props: Node['props']) => ({ type, props: props ?? {} });
  const modules: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'expo-router': { router: { push, replace } },
    '@/components/themed-text': { ThemedText: 'ThemedText' },
    '@/components/ui': { Button: 'Button', Screen: 'Screen' },
    '@/features/insights/screen': { InsightsScreen: 'InsightsScreen' },
    '@/state/access': { rootNavigationAccess },
    '@/state/store': { useStore: () => ({ state: snapshot, storageStatus: status, retryStorage: retry }) },
  };
  const source = readFileSync(new URL('../../../apps/mobile/src/app/insights.tsx', import.meta.url), 'utf8');
  const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports: { default?: () => unknown } = {};
  runInNewContext(javascript, { exports, __DEV__: development, require: (name: string) => {
    if (!(name in modules)) throw new Error(`Unexpected import: ${name}`);
    return modules[name];
  } });
  const visit = (value: unknown): Node[] => {
    if (Array.isArray(value)) return value.flatMap(visit);
    if (!value || typeof value !== 'object' || !('type' in value) || !('props' in value)) return [];
    const node = value as Node;
    if (typeof node.type === 'function') return visit(node.type(node.props));
    return [node, ...visit(node.props.children)];
  };
  return { nodes: visit(exports.default!()), replace, retry };
}

describe('insights route safety and storage access', () => {
  it('never renders private data before hydration, after read errors, before screening, in safety mode, or in release', () => {
    const safe = state();
    for (const [snapshot, status, dev] of [
      [initialState, 'loading', true], [safe, 'read-error', true],
      [{ ...safe, safetyScreenDone: false }, 'ready', true],
      [{ ...safe, safetyMode: true }, 'ready', true], [safe, 'ready', false],
    ] as const) {
      const { nodes, replace } = routeNodes(snapshot, status, dev);
      expect(nodes.some((n) => n.type === 'InsightsScreen')).toBe(false);
      const support = nodes.find((n) => n.type === 'Button' && n.props.label === 'Safety & Support');
      expect(support).toBeDefined();
      (support!.props.onPress as () => void)();
      expect(replace).toHaveBeenCalledWith('/safety');
    }
  });

  it('allows insights after a successful read, including a write-error notice, and offers retry on a read error', () => {
    const safe = state();
    for (const status of ['ready', 'write-error'] as const) {
      const summary = routeNodes(safe, status, true).nodes.find((n) => n.type === 'InsightsScreen');
      expect(summary?.props.state).toBe(safe);
      expect(summary?.props.storageStatus).toBe(status);
    }
    const { nodes, retry } = routeNodes(safe, 'read-error', true);
    const button = nodes.find((n) => n.type === 'Button' && n.props.label === 'Retry reading data');
    expect(button).toBeDefined();
    (button!.props.onPress as () => void)();
    expect(retry).toHaveBeenCalled();
  });
});

function screenNodes(snapshot: AppState, status: AccessStorageStatus) {
  const push = vi.fn();
  const jsx = (type: Node['type'], props: Node['props']) => ({ type, props: props ?? {} });
  const modules: Record<string, unknown> = {
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'expo-router': { router: { push } },
    'react-native': { StyleSheet: { create: (styles: unknown) => styles }, View: 'View' },
    '@/components/themed-text': { ThemedText: 'ThemedText' },
    '@/components/ui': { Button: 'Button', Card: 'Card', Pill: 'Pill', Screen: 'Screen', Section: 'Section' },
    '@/content': { content },
    './aggregate': { aggregateInsights },
  };
  const source = readFileSync(new URL('../../../apps/mobile/src/features/insights/screen.tsx', import.meta.url), 'utf8');
  const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const exports: { InsightsScreen?: (props: { state: AppState; storageStatus: AccessStorageStatus }) => unknown } = {};
  runInNewContext(javascript, { exports, require: (name: string) => {
    if (!(name in modules)) throw new Error(`Unexpected import: ${name}`);
    return modules[name];
  } });
  const visit = (value: unknown): Node[] => {
    if (Array.isArray(value)) return value.flatMap(visit);
    if (!value || typeof value !== 'object' || !('type' in value) || !('props' in value)) return [];
    const node = value as Node;
    if (typeof node.type === 'function') return visit(node.type(node.props));
    return [node, ...visit(node.props.children)];
  };
  return { nodes: visit(exports.InsightsScreen!({ state: snapshot, storageStatus: status })), push };
}

const visibleText = (nodes: Node[]) => nodes.flatMap((n) => {
  const children = n.type === 'ThemedText' ? n.props.children : undefined;
  return typeof children === 'string' || typeof children === 'number' ? [String(children)] : [];
}).join(' ');

describe('personal insights presentation', () => {
  it('shows an empty state, truthful privacy notice, and accessible support', () => {
    const { nodes, push } = screenNodes(state(), 'ready');
    const text = visibleText(nodes);
    expect(text).toContain('Nothing to show yet');
    expect(text).toContain('unencrypted');
    expect(text).toContain('does not send or share it with a partner');
    expect(text).toContain('awaiting clinical review');
    const support = nodes.find((n) => n.type === 'Button' && n.props.label === 'Safety & Support');
    expect(support).toBeDefined();
    (support!.props.onPress as () => void)();
    expect(push).toHaveBeenCalledWith('/safety');
    expect(nodes.some((n) => n.type === 'ThemedText' && n.props.accessibilityRole === 'header')).toBe(true);
  });

  it('shows counts, omits sensitive content, and warns when writes fail', () => {
    const data = state();
    data.journal = [journal(new Date().toISOString())];
    data.checkins = [checkin(new Date().toISOString())];
    data.results = { [assessment.id]: [result(assessment.id), result(assessment.id, ['sensitive flag'])] };
    const { nodes } = screenNodes(data, 'write-error');
    const text = visibleText(nodes);
    expect(text).toContain('Journal entries');
    expect(text).toContain('Some changes could not be saved');
    expect(text).not.toContain('private journal text');
    expect(text).not.toContain('private prompt');
    expect(text).not.toContain('private note');
    expect(text).not.toContain('sensitive flag');
    expect(nodes.some((n) => n.props.accessibilityRole === 'alert')).toBe(true);
  });
});
