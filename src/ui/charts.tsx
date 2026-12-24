// Small local SVG charts. Every chart has its numbers in words or a table next to it.
import { useState } from 'preact/hooks';
import { niceTicks, shortNumber } from '../domain/chart';

export interface Point {
  /** short text under the chart */
  label: string;
  /** full name, shown when touched */
  title: string;
  value: number;
}

const W = 320, LEFT = 40, RIGHT = 4, TOP = 10, BOTTOM = 24;

function scale(values: number[], unit: number, height: number) {
  const ticks = niceTicks(Math.min(0, ...values) / unit, Math.max(0, ...values) / unit);
  const low = ticks[0]! * unit;
  const high = ticks[ticks.length - 1]! * unit;
  return { ticks, y: (v: number) => TOP + ((high - v) / (high - low)) * (height - TOP - BOTTOM) };
}
const Grid = ({ ticks, y, unit }: { ticks: number[]; y: (v: number) => number; unit: number }) => (
  <>
    {ticks.map((t) => (
      <g key={t}>
        <line x1={LEFT} x2={W} y1={y(t * unit)} y2={y(t * unit)} class={t === 0 ? 'axis' : 'gridline'} />
        <text x={LEFT - 6} y={y(t * unit) + 4} text-anchor="end">{shortNumber(t)}</text>
      </g>
    ))}
  </>
);
/** Which point the finger or mouse is on. `spread` is the distance between points in chart units. */
function usePicker(count: number, first: number, spread: number) {
  const [picked, setPicked] = useState<number | null>(null);
  const pick = (e: PointerEvent) => {
    const box = (e.currentTarget as SVGElement).getBoundingClientRect();
    const i = Math.round((((e.clientX - box.left) / box.width) * W - first) / spread);
    setPicked(Math.max(0, Math.min(count - 1, i)));
  };
  return {
    on: picked !== null && picked < count ? picked : null,
    events: { onPointerDown: pick, onPointerMove: pick, onPointerLeave: (e: PointerEvent) => e.pointerType === 'mouse' && setPicked(null) },
  };
}

/** Sales and profit as two lines on one scale. The first line has a soft glow under it. */
export function TrendLines({ points, series, format, unit = 1, name }: {
  points: { label: string; title: string; values: number[] }[];
  series: { name: string; color: string }[];
  format: (v: number) => string;
  unit?: number;
  name: string;
}) {
  const H = 176;
  const { ticks, y } = scale(points.flatMap((p) => p.values), unit, H);
  const room = W - LEFT - RIGHT - 16;
  const spread = points.length > 1 ? room / (points.length - 1) : 1;
  const x = (i: number) => LEFT + 8 + (points.length > 1 ? i * spread : room / 2);
  const { on, events } = usePicker(points.length, x(0), spread);
  const every = Math.ceil(points.length / 6);
  const path = (k: number) => points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.values[k]!).toFixed(1)}`).join('');
  const dots = on ?? points.length - 1;
  return (
    <figure class="chart">
      <div aria-live="polite">
        <div class="small">{on === null ? 'All these days' : points[on]!.title}</div>
        <div class="legend">
          {series.map((s, k) => (
            <span key={s.name}><span class="swatch" style={{ background: s.color }} aria-hidden="true" />{s.name} <b>{format(on === null ? points.reduce((t, p) => t + p.values[k]!, 0) : points[on]!.values[k]!)}</b></span>
          ))}
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={name} {...events}>
        <defs>
          <linearGradient id="glow" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color={series[0]!.color} stop-opacity="0.45" />
            <stop offset="1" stop-color={series[0]!.color} stop-opacity="0" />
          </linearGradient>
        </defs>
        <Grid ticks={ticks} y={y} unit={unit} />
        {points.length > 1 && <path d={`${path(0)}L${x(points.length - 1)} ${y(0)}L${x(0)} ${y(0)}z`} fill="url(#glow)" />}
        {on !== null && <line x1={x(on)} x2={x(on)} y1={TOP} y2={H - BOTTOM} class="axis" />}
        {series.map((s, k) => <path key={s.name} d={path(k)} fill="none" stroke={s.color} stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" />)}
        {series.map((s, k) => <circle key={s.name} cx={x(dots)} cy={y(points[dots]!.values[k]!)} r="4.5" fill={s.color} stroke="var(--hero)" stroke-width="2" />)}
        {points.map((p, i) => (points.length - 1 - i) % every === 0 && (
          <text key={p.title} x={x(i)} y={H - 6} text-anchor={points.length > 1 && i === points.length - 1 ? 'end' : 'middle'} dx={points.length > 1 && i === points.length - 1 ? 8 : 0}>{p.label}</text>
        ))}
      </svg>
    </figure>
  );
}

/** Columns. Slide a finger across to read each one. With `best`, only the highest is in full colour. */
export function Columns({ points, format, unit = 1, name, color = 'var(--c1)', best: emphasise }: {
  points: Point[]; format: (v: number) => string; unit?: number; name: string; color?: string; best?: boolean;
}) {
  const H = 160;
  const values = points.map((p) => p.value);
  const { ticks, y } = scale(values, unit, H);
  const band = (W - LEFT - RIGHT) / points.length;
  const wide = Math.min(24, Math.max(2, band - 2));
  const every = Math.ceil(points.length / 7);
  const best = values.indexOf(Math.max(...values));
  const { on, events } = usePicker(points.length, LEFT + band / 2, band);
  const shown = on ?? best;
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
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${name}. Best: ${points[best]!.title}, ${format(points[best]!.value)}`} {...events}>
        <Grid ticks={ticks} y={y} unit={unit} />
        {points.map((p, i) => {
          const middle = LEFT + band * (i + 0.5);
          return (
            <g key={p.title}>
              {p.value !== 0 && <path d={column(p.value, middle - wide / 2)} fill={color} opacity={(on !== null || emphasise) && i !== shown ? 0.4 : 1} />}
              {(points.length - 1 - i) % every === 0 && <text x={middle} y={H - 6} text-anchor="middle">{p.label}</text>}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

/** One whole split into parts. The names, amounts and shares are always written out below. */
export function PartsBar({ parts, format, name }: { parts: { label: string; value: number; color: string }[]; format: (v: number) => string; name: string }) {
  const real = parts.filter((p) => p.value > 0);
  const total = real.reduce((s, p) => s + p.value, 0);
  if (!total) return null;
  return (
    <div class="stack tight">
      <div class="parts" role="img" aria-label={`${name}: ${real.map((p) => `${p.label} ${format(p.value)}`).join(', ')}`}>
        {real.map((p) => <span key={p.label} style={{ flex: `${p.value} 1 0`, background: p.color }} />)}
      </div>
      {parts.filter((p) => p.value !== 0).map((p) => (
        <div key={p.label} class="row">
          <span class="swatch" style={{ background: p.color }} aria-hidden="true" />
          <span class="grow">{p.label} {p.value > 0 && <span class="small muted">{Math.round((p.value / total) * 100)}%</span>}</span><b class="nowrap">{format(p.value)}</b>
        </div>
      ))}
    </div>
  );
}

/** Names with a bar each, longest first. */
export function NameBars({ rows, format }: { rows: { key: string; name: string; value: number; color: string }[]; format: (v: number) => string }) {
  const most = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div class="stack">
      {rows.map((r) => (
        <div key={r.key} class="stack tight">
          <div class="row"><span class="grow">{r.name}</span><b class="nowrap">{format(r.value)}</b></div>
          <span class="track" aria-hidden="true"><span style={{ width: `${Math.max(0, (r.value / most) * 100)}%`, background: r.color }} /></span>
        </div>
      ))}
    </div>
  );
}
