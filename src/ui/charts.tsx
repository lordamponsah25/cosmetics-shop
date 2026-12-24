// Small local SVG charts. Every chart has its numbers in words or a table next to it.
import { useState } from 'preact/hooks';
import { niceTicks, shortNumber } from '../domain/chart';

export interface Point {
  /** short text under the column */
  label: string;
  /** full name, shown when touched */
  title: string;
  value: number;
}

const W = 320, H = 180, LEFT = 40, TOP = 10, BOTTOM = 24;

/** Columns over time. Slide a finger across to read each one. `unit` turns a value into axis numbers. */
export function Columns({ points, format, unit = 1, name }: { points: Point[]; format: (v: number) => string; unit?: number; name: string }) {
  const [picked, setPicked] = useState<number | null>(null);
  const values = points.map((p) => p.value);
  const ticks = niceTicks(Math.min(0, ...values) / unit, Math.max(0, ...values) / unit);
  const low = ticks[0]! * unit;
  const high = ticks[ticks.length - 1]! * unit;
  const y = (v: number) => TOP + ((high - v) / (high - low)) * (H - TOP - BOTTOM);
  const band = (W - LEFT - 4) / points.length;
  const wide = Math.min(24, Math.max(2, band - 2));
  const every = Math.ceil(points.length / 7);
  const best = values.indexOf(Math.max(...values));
  const on = picked !== null && picked < points.length ? picked : null;
  const shown = on ?? best;
  const pick = (e: PointerEvent) => {
    const box = (e.currentTarget as SVGElement).getBoundingClientRect();
    const i = Math.floor((((e.clientX - box.left) / box.width) * W - LEFT) / band);
    setPicked(Math.max(0, Math.min(points.length - 1, i)));
  };
  const column = (v: number, x: number) => {
    const [zero, tip] = [y(0), y(v)];
    const r = Math.min(4, wide / 2, Math.abs(zero - tip));
    const s = v < 0 ? -r : r;
    return `M${x} ${zero}V${tip + s}q0 ${-s} ${r} ${-s}h${wide - 2 * r}q${r} 0 ${r} ${s}V${zero}z`;
  };
  return (
    <figure class="chart">
      <figcaption aria-live="polite">
        <span class="small muted">{on === null ? `Best: ${points[shown]!.title}` : points[shown]!.title}</span>
        <b>{format(points[shown]!.value)}</b>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${name}. Best: ${points[best]!.title}, ${format(points[best]!.value)}`}
        onPointerDown={pick} onPointerMove={pick} onPointerLeave={(e) => e.pointerType === 'mouse' && setPicked(null)}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={LEFT} x2={W} y1={y(t * unit)} y2={y(t * unit)} class={t === 0 ? 'axis' : 'gridline'} />
            <text x={LEFT - 6} y={y(t * unit) + 4} text-anchor="end">{shortNumber(t)}</text>
          </g>
        ))}
        {points.map((p, i) => {
          const middle = LEFT + band * (i + 0.5);
          return (
            <g key={p.title}>
              {p.value !== 0 && <path d={column(p.value, middle - wide / 2)} fill="var(--plum)" opacity={on === null || on === i ? 1 : 0.4} />}
              {(points.length - 1 - i) % every === 0 && <text x={middle} y={H - 6} text-anchor="middle">{p.label}</text>}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

/** One whole split into parts. The names and amounts are always written out below. */
export function PartsBar({ parts, format, name }: { parts: { label: string; value: number; color: string }[]; format: (v: number) => string; name: string }) {
  const real = parts.filter((p) => p.value > 0);
  const total = real.reduce((s, p) => s + p.value, 0);
  if (!total) return null;
  let x = 0;
  return (
    <div class="stack tight">
      <svg class="parts" viewBox="0 0 300 12" preserveAspectRatio="none" role="img" aria-label={`${name}: ${real.map((p) => `${p.label} ${format(p.value)}`).join(', ')}`}>
        {real.map((p) => {
          const start = x;
          x += (p.value / total) * 300;
          return <rect key={p.label} x={start} y="0" width={Math.max(1.5, x - start - (x < 299 ? 2 : 0))} height="12" fill={p.color} />;
        })}
      </svg>
      {parts.filter((p) => p.value !== 0).map((p) => (
        <div key={p.label} class="row">
          <span class="swatch" style={{ background: p.color }} aria-hidden="true" />
          <span class="grow">{p.label} {p.value > 0 && <span class="small muted">{Math.round((p.value / total) * 100)}%</span>}</span><b>{format(p.value)}</b>
        </div>
      ))}
    </div>
  );
}
