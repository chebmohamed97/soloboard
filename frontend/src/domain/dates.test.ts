import { expect, test } from 'bun:test';
import { editedLabel } from '../notes/notes';
import { dueLabel, isoDay } from './dates';

declare const process: { env: Record<string, string | undefined> };

test('labels show the right day in every time zone, also after the zone changes', () => {
  const zone = process.env.TZ;
  try {
    for (const name of ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/New_York']) {
      process.env.TZ = name;
      const now = new Date(), year = now.getFullYear();
      expect(dueLabel(isoDay())).toBe('Today');
      expect(dueLabel(isoDay(1))).toBe('Tomorrow');
      expect(dueLabel(`${year + 2}-01-01`)).toBe(`Jan 1, ${year + 2}`);
      expect(dueLabel(`${year - 2}-12-31`)).toBe(`Dec 31, ${year - 2}`);
      // A day of this year that is never today or tomorrow.
      expect(dueLabel(now.getMonth() < 6 ? `${year}-11-09` : `${year}-02-09`)).toBe(now.getMonth() < 6 ? 'Nov 9' : 'Feb 9');
      for (const hour of [0, 23]) expect(editedLabel(new Date(2024, 4, 3, hour).toISOString(), new Date(2024, 7, 1))).toBe('3 May');
    }
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});
