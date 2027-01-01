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

// Making a formatter is slow, so each is made once. They work in UTC, because one that
// follows the time zone would keep the old one when that changes while the app is open.
const dayFormats = (locale: string) => {
  const day = { month: 'short', day: 'numeric', timeZone: 'UTC' } as const;
  return { short: new Intl.DateTimeFormat(locale, day), withYear: new Intl.DateTimeFormat(locale, { ...day, year: 'numeric' }) };
};
const formats = { 'en-US': dayFormats('en-US'), 'en-GB': dayFormats('en-GB') };

// The day and month of a date in the time zone of this device, and the year unless it is the one of `now`.
export function dayLabel(date: Date, locale: keyof typeof formats, now = new Date()) {
  if (Number.isNaN(date.getTime())) return String(date);
  const day = new Date(0);
  day.setUTCFullYear(date.getFullYear(), date.getMonth(), date.getDate());
  return formats[locale][date.getFullYear() === now.getFullYear() ? 'short' : 'withYear'].format(day);
}

export function dueLabel(due: string) {
  const days = daysUntil(due);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return dayLabel(new Date(`${due}T12:00:00`), 'en-US');
}
