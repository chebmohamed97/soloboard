import { describe, expect, test } from 'bun:test';
import { at, note } from '../store/testing';
import { editedLabel, editedText, findNotes, latestFirst, preview } from './notes';

const ids = (notes: { id: string }[]) => notes.map(n => n.id);

test('the last edited note comes first', () => {
  expect(ids(latestFirst([note('a'), note('b', { updatedAt: at(2) }), note('c', { updatedAt: at(1) })]))).toEqual(['b', 'c', 'a']);
});

test('the preview is the first line that says something', () => {
  expect(preview({ text: '\n  \n  First line\nSecond' })).toBe('First line');
  expect(preview({ text: ' \n ' })).toBe('');
});

describe('when it was edited', () => {
  const now = new Date(2027, 0, 1, 12);
  const labels = (...parts: [number, number, number, number, number]) => { const iso = new Date(...parts).toISOString(); return [editedLabel(iso, now), editedText(iso, now)]; };
  test('is said with the time today, and with less detail later', () => {
    expect(labels(2027, 0, 1, 9, 42)).toEqual(['Today, 09:42', 'Edited today, 09:42']);
    expect(labels(2026, 11, 31, 23, 5)).toEqual(['Yesterday', 'Edited yesterday, 23:05']);
    expect(labels(2026, 11, 27, 8, 0)).toEqual(['27 Dec 2026', 'Edited 27 Dec 2026']);
    expect(editedLabel(new Date(2027, 0, 1).toISOString(), new Date(2027, 5, 1))).toBe('1 Jan');
  });
});

test('search looks in titles and texts, with titles first', () => {
  const notes = [note('a', { text: 'about Boats', updatedAt: at(3) }), note('b', { title: 'Boat' }), note('c')];
  expect(ids(findNotes(notes, 'boat', 4))).toEqual(['b', 'a']);
  expect(ids(findNotes(notes, 'boat', 1))).toEqual(['b']);
});
