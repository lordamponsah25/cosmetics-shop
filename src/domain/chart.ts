/** Round axis numbers (steps of 1, 2 or 5) that cover low..high and always include 0. */
export function niceTicks(low: number, high: number): number[] {
  const rough = Math.max(1, (high - low) / 3);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((n) => n * power).find((s) => s >= rough)!;
  const first = Math.floor(low / step);
  const last = Math.max(first + 1, Math.ceil(high / step));
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

/** 950, 1,500, 12K, 1.5M: short enough for the side of a chart. */
export function shortNumber(n: number): string {
  const size = Math.abs(n);
  if (size >= 1e6) return `${n / 1e6}M`;
  if (size >= 1e4) return `${n / 1e3}K`;
  return n.toLocaleString('en-GB');
}
