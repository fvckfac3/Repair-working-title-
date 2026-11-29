import type { Activity } from '@repair/content-schema';
import type { AppState } from '../../state/model';

export type InsightsInput = Pick<AppState, 'results' | 'progress' | 'checkins' | 'journal'>;

export interface InsightDay {
  /** Local calendar date, YYYY-MM-DD. */
  day: string;
  checkins: number;
  journalEntries: number;
  activityCompletions: number;
}

export interface PersonalInsights {
  checkins: number;
  dailyCheckins: number;
  weeklyCheckins: number;
  journalEntries: number;
  activitiesCompleted: number;
  activitiesStarted: number;
  reflectionEntries: number;
  recentDays: InsightDay[];
}

/** Only accept actual ISO timestamps with an explicit zone; do not normalize invalid dates. */
function timestamp(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return undefined;
  const [, y, m, d, h, min, sec, zone] = match;
  const year = Number(y), month = Number(m), day = Number(d);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > (daysInMonth[month - 1] ?? 0) ||
      Number(h) > 23 || Number(min) > 59 || Number(sec) > 59) return undefined;
  if (zone !== 'Z' && (Number(zone!.slice(1, 3)) > 23 || Number(zone!.slice(4, 6)) > 59)) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function localDateKey(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${String(date.getFullYear()).padStart(4, '0')}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/**
 * Counts only the supplied snapshot. No answers, journal text, assessment detail,
 * flags, or activity identifiers are returned. Recent activity is seven local
 * calendar days through `now`; invalid and future timestamps are excluded.
 * Totals include undated records. Results must be known, non-safety and unflagged.
 */
export function aggregateInsights(input: InsightsInput, activities: readonly Activity[], now: Date): PersonalInsights {
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) throw new RangeError('A valid current date is required');
  const firstDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
  const activityIds = new Set(activities.filter((a) => a.type !== 'assessment').map((a) => a.id));
  const reflectionIds = new Set(activities.filter((a) => a.type === 'assessment' && (a.kind === 'standard' || a.kind === 'onboarding')).map((a) => a.id));
  const recent = new Map<string, InsightDay>();

  const recordDate = (value: unknown, category: 'checkins' | 'journalEntries' | 'activityCompletions') => {
    const time = timestamp(value);
    if (time === undefined || time < firstDay || time > nowMs) return;
    const day = localDateKey(new Date(time));
    const entry = recent.get(day) ?? { day, checkins: 0, journalEntries: 0, activityCompletions: 0 };
    entry[category] += 1;
    recent.set(day, entry);
  };

  const dailyCheckins = input.checkins.filter((c) => c.kind === 'daily').length;
  const weeklyCheckins = input.checkins.filter((c) => c.kind === 'weekly').length;
  input.checkins.forEach((c) => recordDate(c.createdAt, 'checkins'));
  input.journal.forEach((j) => recordDate(j.createdAt, 'journalEntries'));

  let activitiesCompleted = 0;
  let activitiesStarted = 0;
  Object.entries(input.progress).forEach(([id, progress]) => {
    if (!activityIds.has(id)) return;
    if (progress.status === 'completed') {
      activitiesCompleted += 1;
      recordDate(progress.completedAt, 'activityCompletions');
    } else if (progress.status === 'started') {
      activitiesStarted += 1;
    }
  });

  let reflectionEntries = 0;
  Object.entries(input.results).forEach(([id, entries]) => {
    if (!reflectionIds.has(id)) return;
    entries.forEach(({ result }) => {
      if (result.assessmentId === id && Array.isArray(result.flags) && result.flags.length === 0) reflectionEntries += 1;
    });
  });

  return {
    checkins: input.checkins.length,
    dailyCheckins,
    weeklyCheckins,
    journalEntries: input.journal.length,
    activitiesCompleted,
    activitiesStarted,
    reflectionEntries,
    recentDays: Array.from(recent.values()).sort((a, b) => b.day.localeCompare(a.day)),
  };
}
