import { expect, test } from 'bun:test';
import { knownKey, withCurrent, withoutOlder } from './ownKey';

const [a, b, c] = ['a', 'b', 'c'].map(id => ({ key: `key ${id}`, id }));

test('a new key keeps the ones before it, and ends the attempt to change it', () => {
  expect(withCurrent(undefined, a)).toEqual(a);
  const changed = withCurrent({ ...a, next: b }, b);
  expect(changed).toEqual({ ...b, older: [a] });
  expect(withCurrent(changed, c)).toEqual({ ...c, older: [b, a] });
  // Going back does not list a key twice.
  expect(withCurrent(changed, a)).toEqual({ ...a, older: [b] });
});

test('hearing of the same key again does not drop a new one that is on its way', () => {
  expect(withCurrent({ ...a, next: b }, a)).toEqual({ ...a, next: b });
});

test('only the current and older keys open documents', () => {
  const own = { ...b, older: [a], next: c };
  expect([a, b, c].map(({ id }) => knownKey(own, id)?.key)).toEqual(['key a', 'key b', undefined]);
  expect(knownKey(undefined, 'a')).toBeUndefined();
});

test('older keys go once they are not needed, unless the key was changed again', () => {
  const done = { ...b, older: [a] };
  expect(withoutOlder({ ...done, next: c }, done)).toEqual({ ...b, next: c });
  expect(withoutOlder({ ...c, older: [b, a] }, done)).toEqual({ ...c, older: [b, a] });
  expect(withoutOlder({ ...b, older: [c, a] }, done)).toEqual({ ...b, older: [c] });
});
