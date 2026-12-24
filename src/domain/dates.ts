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
