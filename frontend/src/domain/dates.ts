const pad = (n: number) => String(n).padStart(2, '0');

// The calendar day `offset` days from today, in the form date inputs use.
export function isoDay(offset = 0) {
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

// Whole days from today; negative once the date has passed.
export function daysUntil(due: string) {
  const [year, month, day] = due.split('-').map(Number);
  const now = new Date();
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
}

// Formatters are slow to make, so they are made once. They are in UTC because each keeps the time zone it was made in.
const dayAndMonth = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dayMonthAndYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

export function dueLabel(due: string) {
  const days = daysUntil(due);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  const date = new Date(`${due}T12:00:00Z`);
  return (date.getUTCFullYear() === new Date().getFullYear() ? dayAndMonth : dayMonthAndYear).format(date);
}
