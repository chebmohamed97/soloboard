import { describe, expect, test } from 'bun:test';
import { claimsOf, isUsable } from './token';

const base64url = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const tokenWith = (claims: object) => `x.${base64url(JSON.stringify(claims))}.y`;
const token = tokenWith({ sub: 'ann', name: 'Zoë Müller', iat: 1000, exp: 1300 });

test('claims are read with accents, and a broken token has none', () => {
  expect(claimsOf(token)).toMatchObject({ sub: 'ann', name: 'Zoë Müller' });
  for (const broken of [undefined, '', 'x', 'x.%%.y', tokenWith([]).slice(0, 3)]) expect(claimsOf(broken).sub).toBeUndefined();
});

describe('a saved token is used again', () => {
  const at = (seconds: number, timeSkew: number | null | undefined = 0) => isUsable(token, timeSkew, seconds * 1000);
  test('until shortly before it expires', () => {
    expect([1000, 1269, 1271, 2000].map(s => at(s))).toEqual([true, true, false, false]);
  });
  test('by the clock of the server', () => {
    expect([at(4700, 3600), at(4900, 3600), at(1100, -200)]).toEqual([true, false, false]);
  });
  test('not after the clock was set back, or when the difference is unknown', () => {
    expect([at(500), at(1100, null), isUsable(token, undefined, 1_100_000), isUsable(undefined, 0, 1_100_000)]).toEqual([false, false, false, false]);
  });
});
