import { expect, test } from 'bun:test';
import { dropIntent, keepIntent, resumeIntent, takeIntent, takeKeyIntent, takeShareIntent } from './intent';
import { FakeStorage } from '../store/testing';

const back = 'https://example.test/data#state=abc&code=def';
const withStorage = (run: () => void) => () => {
  const scope = globalThis as { sessionStorage?: unknown };
  scope.sessionStorage = new FakeStorage();
  try { run(); } finally { delete scope.sessionStorage; }
};

test('an intent survives signing in, exactly once', withStorage(() => {
  keepIntent('sync', 'sign-in');
  resumeIntent(back);
  expect(takeIntent('sync')).toBe(true);
  expect(takeIntent('sync')).toBe(false);
  resumeIntent(back);
  expect(takeIntent('sync')).toBe(false);
}));

test('an abandoned sign-in cancels the intent for good', withStorage(() => {
  for (const address of ['https://example.test/data', 'https://example.test/data#state=abc&error=access_denied']) {
    keepIntent('sync', 'sign-in');
    resumeIntent(address);
    expect(takeIntent('sync')).toBe(false);
    // Signing in later for another reason does not bring it back.
    resumeIntent(back);
    expect(takeIntent('sync')).toBe(false);
  }
}));

test('a reload that picks up a sign-in from another tab keeps the intent', withStorage(() => {
  keepIntent('sync', 'reload');
  resumeIntent('https://example.test/data');
  expect(takeIntent('sync')).toBe(true);
}));

test('unknown and dropped intents are ignored', withStorage(() => {
  sessionStorage.setItem('soloboard-intent', 'reload something');
  resumeIntent(back);
  expect(takeIntent('sync')).toBe(false);
  keepIntent('sync', 'reload');
  dropIntent();
  resumeIntent(back);
  expect(takeIntent('sync')).toBe(false);
}));

test('sharing remembers the project', withStorage(() => {
  keepIntent('share:abc123', 'sign-in');
  resumeIntent(back);
  expect(takeIntent('sync')).toBe(false);
  expect(takeShareIntent()).toBe('abc123');
  expect(takeShareIntent()).toBe('');
}));

test('a scanned key survives signing in, once, and is dropped if that is abandoned', withStorage(() => {
  const key = '0123-4567-89AB-CDEF-GHJK-MNPQ-RSTV';
  keepIntent(`key:${key}`, 'sign-in');
  resumeIntent(back);
  expect(sessionStorage.getItem('soloboard-intent')).toBeNull();
  expect(takeShareIntent()).toBe('');
  expect(takeKeyIntent()).toBe(key);
  expect(takeKeyIntent()).toBe('');
  keepIntent(`key:${key}`, 'sign-in');
  resumeIntent('https://example.test/');
  expect(takeKeyIntent()).toBe('');
}));
