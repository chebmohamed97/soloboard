import { expect, test } from 'bun:test';
import { accessCode, newSecret, readAccess } from './secret';

test('the access code is the one that the server derives', async () => {
  // The same example as in backend/agents_test.go.
  expect(await accessCode('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ')).toBe('Q5-k4h9yYmb-xHue5Ucu3cdR7eM6bDoXEJEpYO9lQLA');
});

test('a secret is 256 random bits', () => {
  expect(newSecret()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(newSecret() === newSecret()).toBe(false);
});

test('anything unexpected in storage means no access', () => {
  const secret = newSecret();
  for (const value of [undefined, null, 'text', {}, { secret }, { secret: 'short', projects: [] }, { secret, projects: 'all' }]) expect(readAccess(value)).toBeUndefined();
  expect(readAccess({ secret, projects: [], off: true })).toEqual({ secret, projects: [], allowed: [], app: [], off: true });
  expect(readAccess({ secret, projects: [{ id: 'a', online: 'yes' }, null, { id: 3 }] })).toEqual({ secret, projects: [{ id: 'a', online: false }], allowed: [], app: [] });
});

test('only known permissions count, and a project without its own has none', () => {
  const secret = newSecret();
  const stored = { secret, allowed: ['edit_tasks', 'everything'], app: ['add_projects', 'delete_tasks'], projects: [{ id: 'a', online: false, allowed: ['delete_tasks', 5] }, { id: 'b', online: true }, { id: 'c', online: false, allowed: 'all' }] };
  expect(readAccess(stored)).toEqual({ secret, allowed: ['edit_tasks'], app: ['add_projects'], projects: [{ id: 'a', online: false, allowed: ['delete_tasks'] }, { id: 'b', online: true }, { id: 'c', online: false, allowed: [] }] });
});
