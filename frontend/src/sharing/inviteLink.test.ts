import { expect, test } from 'bun:test';
import { createProjectKey } from '../encryption/projectKey';
import { inviteIn, inviteLink } from './inviteLink';

(globalThis as { window?: unknown }).window ??= { location: { origin: 'https://board.test' } };

test('a link carries the token and the key, and both leave the address', () => {
  const invite = { token: 'abc-_1', key: createProjectKey() }, link = inviteLink(invite);
  expect(new URL(link).search).not.toContain(invite.key);
  expect(inviteIn(link)).toEqual({ invite, rest: '/' });
  expect(inviteIn(`${link.replace('/?', '/projects?view=all&')}`)).toEqual({ invite, rest: '/projects?view=all' });
});

test('a link without a readable key still gives its token', () => {
  expect(inviteLink({ token: 'abc', key: '' })).not.toContain('#');
  for (const hash of ['', '#project-key=', '#project-key=nonsense']) expect(inviteIn(`https://board.test/?invite=abc${hash}`)?.invite).toEqual({ token: 'abc', key: '' });
});

test('other addresses are left alone, but a key without a token is removed', () => {
  expect(inviteIn('https://board.test/projects?x=1#encryption-key=abc')).toBeNull();
  expect(inviteIn(`https://board.test/#project-key=${createProjectKey()}`)).toEqual({ invite: null, rest: '/' });
});
