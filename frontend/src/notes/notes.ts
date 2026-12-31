import type { Note } from '../domain/types';

export const latestFirst = (notes: Note[]) => [...notes].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1));

// The first line that says something, for the list.
export const preview = ({ text }: Pick<Note, 'text'>) => (text.match(/\S.*/)?.[0] ?? '').slice(0, 200);

const dayBefore = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1);
function edited(updatedAt: string, now: Date) {
  const at = new Date(updatedAt), day = at.toDateString();
  const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const date = at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: at.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
  return { day: day === now.toDateString() ? 'Today' : day === dayBefore(now).toDateString() ? 'Yesterday' : '', time, date };
}
export function editedLabel(updatedAt: string, now = new Date()) {
  const { day, time, date } = edited(updatedAt, now);
  return day === 'Today' ? `${day}, ${time}` : day || date;
}
export function editedText(updatedAt: string, now = new Date()) {
  const { day, time, date } = edited(updatedAt, now);
  return `Edited ${day ? `${day.toLowerCase()}, ${time}` : date}`;
}

// Notes that contain the text, with those that have it in their title first.
export function findNotes(notes: Note[], search: string, most: number) {
  const query = search.toLowerCase(), has = (text: string) => text.toLowerCase().includes(query);
  const inTitle = new Set(notes.filter(n => has(n.title)));
  return latestFirst(notes.filter(n => inTitle.has(n) || has(n.text))).sort((a, b) => Number(inTitle.has(b)) - Number(inTitle.has(a))).slice(0, most);
}
