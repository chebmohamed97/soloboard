import { expect, test } from 'bun:test';
import { mergeNote } from './merge';

test('an open note takes over what was changed elsewhere, except what is being edited', () => {
  const base = { title: 'A', text: 'Old' };
  expect(mergeNote(base, { title: 'A', text: 'Mine' }, { title: 'B', text: 'Old' })).toEqual({ form: { title: 'B', text: 'Mine' }, clashes: [] });
  expect(mergeNote(base, { title: 'A', text: 'Mine' }, { title: 'A', text: 'Theirs' })).toEqual({ form: { title: 'A', text: 'Mine' }, clashes: ['text'] });
  expect(mergeNote(base, { title: 'A', text: 'Same' }, { title: 'A', text: 'Same' }).clashes).toEqual([]);
});
