import { useState } from 'preact/hooks';
import { fullName } from '../db/ops';
import { customerRows, rangeReport, shelfValue, supplierRows, type RangeReport } from '../db/queries';
import { MONTHS, addDays, showDay, startOfMonth, startOfWeek, type Day } from '../domain/dates';
import { money } from '../domain/money';
import { Columns, PartsBar } from '../ui/charts';
import { Chips, DateText, Empty, Field, Icon, createStore, useLive, useToday } from '../ui/kit';

type Period = '7' | 'month' | '3m' | '12m' | 'pick';
/** Shared, so Profit and Top Sellers look at the same days. */
const rangeStore = createStore<{ period: Period; from: string; to: string }>({ period: '7', from: '', to: '' });

const FIRST_DAY = '2020-01-01'; // also ignores half-typed years
function daysOf({ period, from, to }: ReturnType<typeof rangeStore.get>, today: Day): [Day, Day] {
  if (period === 'month') return [startOfMonth(today), today];
  if (period === '3m') return [startOfWeek(addDays(today, -84)), today];
  if (period === '12m') return [startOfMonth(addDays(startOfMonth(today), -330)), today];
  if (period === 'pick') {
    const end = to && to < today ? to : today;
    const start = from || startOfMonth(today);
    return [start < FIRST_DAY ? FIRST_DAY : start, end < FIRST_DAY ? FIRST_DAY : end];
  }
  return [addDays(today, -6), today];
}

function RangePicker() {
  const today = useToday();
  const range = rangeStore.use();
  const [from, to] = daysOf(range, today);
  const pick = (period: Period) => rangeStore.set(period === 'pick' ? { period, from, to } : { ...range, period });
  return (
    <>
      <Chips<Period>
        label="Period" value={range.period} onPick={pick}
        options={[['7', '7 days'], ['month', 'This month'], ['3m', '3 months'], ['12m', '12 months'], ['pick', 'Choose dates']]}
      />
      {range.period === 'pick' && (
        <div class="two">
          <Field label="From"><DateText value={range.from} onValue={(v) => rangeStore.set({ ...range, from: v })} /></Field>
          <Field label="To"><DateText value={range.to} onValue={(v) => rangeStore.set({ ...range, to: v })} /></Field>
        </div>
      )}
      {from > to ? <p class="error">The first day must come before the last day.</p> : <p class="small muted">{showDay(from)} to {showDay(to)}</p>}
    </>
  );
}

function useReport(): RangeReport | null | undefined {
  const today = useToday();
  const [from, to] = daysOf(rangeStore.use(), today);
  return useLive(async () => (from > to ? null : rangeReport(from, to)), [from, to]);
}

const Line = ({ label, value, note, strong, minus }: { label: string; value: number; note?: string; strong?: boolean; minus?: boolean }) => (
  <div class={`row sum ${strong ? 'strong' : ''}`}>
    <span class="grow">{label}{note && <><br /><span class="small muted">{note}</span></>}</span>
    <span class="nowrap">{minus && value > 0 ? '− ' : ''}{money(value)}</span>
  </div>
);

type Metric = 'sales' | 'profit' | 'units';
const METRICS: [Metric, string][] = [['sales', 'Sales'], ['profit', 'Profit'], ['units', 'Items sold']];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function Profit() {
  const report = useReport();
  const [metric, setMetric] = useState<Metric>('sales');
  if (report === undefined) return null;
  const t = report?.totals;
  const steps = { day: 'Day by day', week: 'Week by week', month: 'Month by month' };
  const titleOf = (start: Day) => (report?.step === 'month' ? `${MONTHS[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}` : report?.step === 'week' ? `Week of ${showDay(start)}` : showDay(start));
  const labelOf = (start: Day) => (report?.step === 'month' ? MONTHS[Number(start.slice(5, 7)) - 1]!.slice(0, 3) : showDay(start).slice(0, 5));
  const format = (v: number) => (metric === 'units' ? `${v} ${v === 1 ? 'item' : 'items'}` : money(v));
  return (
    <>
      <RangePicker />
      {report && t && (
        <>
          <section class="card">
            <Line label="Total Sales" note="Money in from selling" value={t.sales} strong />
            <Line label="What the goods cost you" value={t.cost} minus />
            <Line label="Gross Profit" note="Before expenses" value={t.grossProfit} strong />
            <Line label="Expenses" value={t.expenses} minus />
            {t.losses > 0 && <Line label="Testers, damaged & expired" value={t.losses} minus />}
            <div class={`row sum net ${t.netProfit < 0 ? 'bad' : ''}`}>
              <span class="grow">{t.netProfit < 0 ? 'Net Loss' : 'Net Profit'}<br /><span class="small">After expenses</span></span>
              <span class="big nowrap">{money(t.netProfit)}</span>
            </div>
            <a class="btn plain full" href="#/more/expenses">See or add expenses</a>
            {t.personal > 0 && <p class="small muted">Personal use: {money(t.personal)} at cost price. It is not taken off your profit.</p>}
          </section>
          {t.count === 0 && t.sales === 0 ? <Empty title="No sales in these days" /> : (
            <>
              <section class="card stack">
                <h2>{steps[report.step]}</h2>
                <Chips label="Show" value={metric} onPick={setMetric} options={METRICS} />
                <Columns
                  name={`${METRICS.find(([m]) => m === metric)![1]}, ${steps[report.step].toLowerCase()}`} unit={metric === 'units' ? 1 : 100} format={format}
                  points={report.buckets.map((b) => ({ label: labelOf(b.start), title: titleOf(b.start), value: b[metric] }))}
                />
                {metric === 'profit' && <p class="small muted">Profit here is before expenses.</p>}
                <details>
                  <summary>See the numbers</summary>
                  <table class="numbers">
                    <thead><tr><th>{report.step === 'day' ? 'Day' : report.step === 'week' ? 'Week' : 'Month'}</th><th>Sales</th><th>Profit</th><th>Items</th></tr></thead>
                    <tbody>{report.buckets.filter((b) => b.units || b.sales || b.profit).map((b) => <tr key={b.start}><td>{titleOf(b.start).replace('Week of ', '')}</td><td>{money(b.sales)}</td><td>{money(b.profit)}</td><td>{b.units}</td></tr>)}</tbody>
                  </table>
                </details>
              </section>
              <section class="card stack">
                <h2>How customers paid</h2>
                <PartsBar name="How customers paid" format={money} parts={[
                  { label: 'Cash', value: t.cash, color: 'var(--chart-cash)' }, { label: 'MoMo', value: t.momo, color: 'var(--chart-momo)' }, { label: 'Pay later', value: t.credit, color: 'var(--chart-credit)' },
                ]} />
                {t.repaid > 0 && <p class="small muted">Customers also paid back {money(t.repaid)} of old credit.</p>}
              </section>
              <section class="card stack">
                <h2>Best days of the week</h2>
                <Columns
                  name="Average sales for each day of the week" unit={100} format={(v) => `${money(v)} on average`}
                  points={report.weekdays.map((value, i) => ({ label: WEEKDAYS[i]!.slice(0, 3), title: WEEKDAYS[i]!, value }))}
                />
              </section>
            </>
          )}
        </>
      )}
      <MoneyNow />
    </>
  );
}

function MoneyNow() {
  const today = useToday();
  const now = useLive(async () => {
    const [shelf, customers, suppliers] = await Promise.all([shelfValue(), customerRows(today), supplierRows()]);
    return { shelf, credit: customers.reduce((s, c) => s + c.owes, 0), owed: suppliers.reduce((s, r) => s + Math.max(0, r.owed), 0) };
  }, [today]);
  if (!now) return null;
  return (
    <section class="card">
      <h2>Your shop right now</h2>
      <Line label="Stock on shelf" note="At what it cost you" value={now.shelf.cost} strong />
      <Line label="Stock on shelf" note="If you sell it all at today’s prices" value={now.shelf.retail} strong />
      <a class="row sum" href="#/customers"><span class="grow">Customers owe you</span><b>{money(now.credit)}</b><Icon name="next" size={18} /></a>
      <a class="row sum" href="#/more/suppliers"><span class="grow">You owe suppliers</span><b>{money(now.owed)}</b><Icon name="next" size={18} /></a>
    </section>
  );
}

export function TopSellers() {
  const report = useReport();
  const [by, setBy] = useState<'units' | 'profit'>('units');
  const [limit, setLimit] = useState(10);
  const list = [...(report?.top ?? [])].sort((a, b) => b[by] - a[by] || b.sales - a.sales);
  const most = Math.max(1, ...list.map((i) => i[by]));
  return (
    <>
      <RangePicker />
      <Chips label="Rank by" even value={by} onPick={setBy} options={[['units', 'Most sold'], ['profit', 'Most profit']]} />
      {report && !list.length && <Empty title="No sales in these days" />}
      {list.length > 0 && (
        <ol class="list plain">
          {list.slice(0, limit).map((i, n) => (
            <li key={i.key} class="item rank">
              <span class="row"><span class="grow"><b>{n + 1}. {fullName(i.name, i.label)}</b></span><b class="nowrap">{by === 'units' ? `${i.units} sold` : money(i.profit)}</b></span>
              <span class="track" aria-hidden="true"><span style={{ width: `${Math.max(0, (i[by] / most) * 100)}%` }} /></span>
              <span class="small muted">{by === 'units' ? `${money(i.profit)} profit` : `${i.units} sold`} · {money(i.sales)} in sales</span>
            </li>
          ))}
        </ol>
      )}
      {list.length > limit && <button class="btn full" onClick={() => setLimit(limit + 10)}>Show more</button>}
    </>
  );
}
