import { describe, expect, test } from 'bun:test';
import { transfer, TwoCopies } from './transfer';

class Refused extends Error {}
const failureOf = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error);

function world(problems: Partial<Record<'copy' | 'original' | 'undone copy', Error>> = {}) {
  const places = new Set(['original']);
  const step = (name: keyof typeof problems) => { if (problems[name]) throw problems[name]; };
  const move = () => transfer({
    copy: async () => { step('copy'); places.add('copy'); return 'copy'; },
    removeOriginal: async () => { step('original'); places.delete('original'); return async () => { places.add('original'); }; },
    removeCopy: async copy => { step('undone copy'); places.delete(copy); },
    isRefused: error => error instanceof Refused,
  });
  return { move, left: () => [...places].sort() };
}

describe('moving a task between two places', () => {
  test('leaves one task, also after an undo', async () => {
    const { move, left } = world();
    const { task, undo } = await move();
    expect(task).toBe('copy');
    expect(left()).toEqual(['copy']);
    await undo();
    expect(left()).toEqual(['original']);
  });

  test('changes nothing if the copy cannot be made', async () => {
    const { move, left } = world({ copy: new Error('offline') });
    expect(String(await failureOf(move()))).toContain('offline');
    expect(left()).toEqual(['original']);
  });

  test('takes the copy back if the original cannot be removed', async () => {
    const { move, left } = world({ original: new Refused('changed') });
    expect(String(await failureOf(move()))).toContain('changed');
    expect(left()).toEqual(['original']);
  });

  test('keeps both if it is not certain that the original was removed, or that the copy was', async () => {
    const lost = world({ original: new Error('connection lost') });
    expect(await failureOf(lost.move()) instanceof TwoCopies).toBe(true);
    expect(lost.left()).toEqual(['copy', 'original']);
    const refused = world({ original: new Refused(), 'undone copy': new Error('connection lost') });
    expect(await failureOf(refused.move()) instanceof TwoCopies).toBe(true);
    const undone = world({ 'undone copy': new Refused() });
    const { undo } = await undone.move();
    expect(await failureOf(undo()) instanceof TwoCopies).toBe(true);
    expect(undone.left()).toEqual(['copy', 'original']);
  });
});
