import { expect, test } from 'bun:test';
import { dayLabel, dueLabel, isoDay } from './dates';

declare const process: { env: Record<string, string | undefined> };
const ownZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
// Runs in this time zone, which changes as it can while the app is open.
function inZone<T>(zone: string, run: () => T) {
  process.env.TZ = zone;
  try { return run(); } finally { process.env.TZ = ownZone; }
}

// How the label was made before, with a new formatter each time.
const made = (date: Date, locale: string, now: Date) => date.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
const zones = ['UTC', 'Europe/Berlin', 'America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Kiritimati', 'Pacific/Niue', 'America/Sao_Paulo', 'Australia/Lord_Howe'];

test('the day follows the time zone, also when it changes while the app is open', () => {
  const late = '2027-03-04T23:30:00.000Z', now = new Date('2027-06-01T12:00:00.000Z');
  const label = (tz: string) => inZone(tz, () => dayLabel(new Date(late), 'en-GB', now));
  expect(['Europe/Berlin', 'America/Los_Angeles', 'Europe/Berlin'].map(label)).toEqual(['5 Mar', '4 Mar', '5 Mar']);
  const newYear = (tz: string) => inZone(tz, () => dayLabel(new Date('2026-12-31T23:30:00.000Z'), 'en-GB', now));
  expect(['Europe/Berlin', 'America/Los_Angeles'].map(newYear)).toEqual(['1 Jan', '31 Dec 2026']);
});

test('the label is the same as from a new formatter', () => {
  const now = new Date('2027-01-01T00:30:00.000Z');
  for (const tz of zones) inZone(tz, () => {
    // A bit more than 11 days apart, so that every month, hour and change of the clock comes up.
    for (let time = Date.UTC(2019, 0, 1); time < Date.UTC(2035, 0, 1); time += 11.37 * 86_400_000) for (const locale of ['en-US', 'en-GB'] as const) {
      const date = new Date(time);
      expect(dayLabel(date, locale, now)).toBe(made(date, locale, now));
    }
    for (const date of [new Date(NaN), new Date('0050-06-15T12:00:00Z'), new Date('9999-12-30T12:00:00Z')]) expect(dayLabel(date, 'en-GB', now)).toBe(made(date, 'en-GB', now));
  });
});

test('a due date is the same day everywhere', () => {
  for (const tz of zones) inZone(tz, () => {
    expect([dueLabel(isoDay()), dueLabel(isoDay(1)), dueLabel('2019-03-31'), dueLabel('2031-12-31')]).toEqual(['Today', 'Tomorrow', 'Mar 31, 2019', 'Dec 31, 2031']);
  });
});
