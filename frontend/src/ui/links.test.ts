import { expect, test } from 'bun:test';
import { textParts } from './links';

const links = (text: string) => textParts(text).flatMap(part => part.href ?? []);

test('finds the web addresses in a text', () => {
  expect(textParts('See https://a.example/x?y=1#z\nor http://b.example now')).toEqual([
    { text: 'See ' }, { text: 'https://a.example/x?y=1#z', href: 'https://a.example/x?y=1#z' }, { text: '\nor ' }, { text: 'http://b.example', href: 'http://b.example' }, { text: ' now' },
  ]);
  expect(textParts('')).toEqual([]);
});

test('leaves out punctuation that belongs to the sentence', () => {
  expect(links('Read https://a.example/b. Then (https://a.example/c), https://a.example/d!')).toEqual(['https://a.example/b', 'https://a.example/c', 'https://a.example/d']);
  expect(links('https://en.wikipedia.example/wiki/Go_(game)')).toEqual(['https://en.wikipedia.example/wiki/Go_(game)']);
});

test('links only to web pages', () => {
  expect(links('javascript:alert(1) data:text/html,x file:///etc ftp://a.example mailto:a@b.example a.example https:// http://.')).toEqual([]);
});

test('keeps every character', () => {
  for (const text of ['https://a.example', ' https://a.example. ', 'https://https://a.example)) x', 'http://[ no']) expect(textParts(text).map(p => p.text).join('')).toBe(text);
});
