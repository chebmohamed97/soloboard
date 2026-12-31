const isSame = <T extends object>(a: T, b: T) => {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key] || (typeof a[key] === 'object' && JSON.stringify(a[key]) === JSON.stringify(b[key])));
};

// The next items, but with the object from before for each one that is still the
// same. An edit or a refresh reads everything again, and this shows what to redraw.
export function keepUnchanged<T extends { id: string }>(before: T[], next: T[]): T[] {
  const byId = new Map(before.map(item => [item.id, item]));
  const items = next.map(item => { const was = byId.get(item.id); return was && isSame(was, item) ? was : item; });
  return items.length === before.length && items.every((item, i) => item === before[i]) ? before : items;
}
