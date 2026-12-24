/** A local calendar day, "YYYY-MM-DD". It sorts correctly as text. */
export type Day = string;

const two = (n: number) => String(n).padStart(2, '0');

export function localDay(d: Date = new Date()): Day {
  return `${String(d.getFullYear()).padStart(4, '0')}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

const parts = (day: Day) => day.split('-').map(Number) as [number, number, number];

/** Midday, so clock changes can never move it to another day. */
export function dayToDate(day: Day): Date {
  const [y, m, d] = parts(day);
  return new Date(y, m - 1, d, 12);
}

export function addDays(day: Day, n: number): Day {
  const [y, m, d] = parts(day);
  return localDay(new Date(y, m - 1, d + n, 12));
}

export function daysBetween(from: Day, to: Day): number {
  const utc = (day: Day) => {
    const [y, m, d] = parts(day);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

export function showDay(day: Day): string {
  if (!day) return '';
  const [y, m, d] = day.split('-');
  return `${d}/${m}/${y}`;
}

export function showTime(at: number): string {
  const d = new Date(at);
  return `${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** 0 = Monday ... 6 = Sunday */
export const weekday = (day: Day) => (dayToDate(day).getDay() + 6) % 7;
export const startOfWeek = (day: Day) => addDays(day, -weekday(day));
export const startOfMonth = (day: Day) => `${day.slice(0, 7)}-01`;
export const endOfMonth = (day: Day) => addDays(startOfMonth(addDays(startOfMonth(day), 32)), -1);
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = (day: Day) => `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
