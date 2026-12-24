import { useState } from 'preact/hooks';
import { fullName } from '../db/ops';
import {
  customerRows, dashboard, expiringSoon, loadCatalog, notSelling, rangeReport, restockRows, shelfValue, supplierRows, type Dashboard, type TopItem,
} from '../db/queries';
import { db } from '../db/schema';
import { MONTHS, addDays, daysBetween, showDay, startOfMonth, startOfWeek, type Day } from '../domain/dates';
import { money } from '../domain/money';
import { changePercent } from '../domain/pace';
import { Columns, NameBars, PartsBar, TrendLines } from '../ui/charts';
import { Chips, DateText, Empty, Field, Icon, createStore, useLive, useLookOnly, useSettings, useToday, type IconName } from '../ui/kit';

type Period = 'today' | '7' | 'month' | '3m' | '12m' | 'pick';
/** Shared, so the overview and Top Sellers look at the same days. */
const rangeStore = createStore<{ period: Period; from: string; to: string }>({ period: '7', from: '', to: '' });

const FIRST_DAY = '2020-01-01'; // also ignores half-typed years
function daysOf({ period, from, to }: ReturnType<typeof rangeStore.get>, today: Day): [Day, Day] {
  if (period === 'today') return [today, today];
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
        options={[['today', 'Today'], ['7', '7 days'], ['month', 'This month'], ['3m', '3 months'], ['12m', '12 months'], ['pick', 'Choose dates']]}
      />
      {range.period === 'pick' && (
        <div class="two">
          <Field label="From"><DateText value={range.from} onValue={(v) => rangeStore.set({ ...range, from: v })} /></Field>
          <Field label="To"><DateText value={range.to} onValue={(v) => rangeStore.set({ ...range, to: v })} /></Field>
        </div>
      )}
      {from > to && <p class="error">The first day must come before the last day.</p>}
    </>
  );
}
const useRange = () => daysOf(rangeStore.use(), useToday());

const Line = ({ label, value, note, strong, minus, color }: { label: string; value: number; note?: string; strong?: boolean; minus?: boolean; color?: string }) => (
  <div class={`row sum ${strong ? 'strong' : ''}`}>
    {color && <span class="swatch" style={{ background: color }} aria-hidden="true" />}
    <span class="grow">{label}{note && <><br /><span class="small muted">{note}</span></>}</span>
    <span class="nowrap">{minus && value > 0 ? '− ' : ''}{money(value)}</span>
  </div>
);
const Kpi = ({ icon, tone, label, value }: { icon: IconName; tone: string; label: string; value: string }) => (
  <div class="card kpi"><div class="row" style={{ gap: '0.5rem' }}><span class={`ico ${tone}`}><Icon name={icon} size={20} /></span><span class="small muted">{label}</span></div><b>{value}</b></div>
);

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const COLORS = [1, 2, 3, 4, 5, 6, 7].map((n) => `var(--c${n})`);

export function Overview() {
  const [from, to] = useRange();
  const data = useLive(async () => {
    if (from > to) return null;
    const [report, categories] = await Promise.all([dashboard(from, to), db.categories.orderBy('id').primaryKeys()]);
    return { report, categories };
  }, [from, to]);
  if (data === undefined) return null;
  return (
    <>
      <RangePicker />
      {data && <Numbers {...data} from={from} to={to} />}
      <MoneyNow />
    </>
  );
}

function Numbers({ report, categories, from, to }: { report: Dashboard; categories: string[]; from: Day; to: Day }) {
  const { totals: t, before, step, buckets } = report;
  const lookOnly = useLookOnly();
  const days = daysBetween(from, to) + 1;
  const words = { day: 'Day by day', week: 'Week by week', month: 'Month by month' }[step];
  const monthOf = (start: Day) => MONTHS[Number(start.slice(5, 7)) - 1]!;
  const titleOf = (start: Day) => (step === 'month' ? `${monthOf(start)} ${start.slice(0, 4)}` : step === 'week' ? `Week of ${showDay(start)}` : showDay(start));
  const labelOf = (start: Day) => (step === 'month' ? monthOf(start).slice(0, 3) : showDay(start).slice(0, 5));
  const change = before && changePercent(t.netProfit, before.netProfit);
  const than = days === 1 ? 'the day before' : `the ${days} days before`;
  const empty = t.count === 0 && t.sales === 0;
  // A colour belongs to a category, not to its place in the list, so it never changes between periods.
  const colorOf = (id: string) => COLORS[categories.indexOf(id)] ?? 'var(--field)';
  const items = (v: number) => `${v} ${v === 1 ? 'item' : 'items'}`;
  return (
    <>
      <section class="hero">
        <div class="small">{from === to ? showDay(from) : `${showDay(from)} to ${showDay(to)}`}</div>
        <div>
          <div class="muted">{t.netProfit < 0 ? 'Net Loss, after expenses' : 'Net Profit, after expenses'}</div>
          <div class="huge">{money(t.netProfit)}</div>
        </div>
        {change !== null && (
          <span class="delta"><Icon name={change > 0 ? 'up' : change < 0 ? 'down' : 'minus'} size={16} />{change === 0 ? `Same as ${than}` : `${Math.abs(change)}% ${change > 0 ? 'more' : 'less'} than ${than}`}</span>
        )}
        {!empty && buckets.length > 1 && (
          <TrendLines
            name={`Sales and gross profit, ${words.toLowerCase()}`} unit={100} format={money}
            series={[{ name: 'Sales', color: 'var(--hero-sales)' }, { name: 'Gross Profit', color: 'var(--hero-profit)' }]}
            points={buckets.map((b) => ({ label: labelOf(b.start), title: titleOf(b.start), values: [b.sales, b.profit] }))}
          />
        )}
      </section>
      <div class="stats">
        <Kpi icon="sell" tone="blue" label="Total Sales" value={money(t.sales)} />
        <Kpi icon="reports" tone="green" label="Gross Profit" value={money(t.grossProfit)} />
        <Kpi icon="truck" tone="orange" label="Expenses" value={money(t.expenses)} />
        <Kpi icon="stock" tone="violet" label="Items sold" value={String(t.units)} />
      </div>
      <Todo />
      {empty ? <Empty title="No sales in these days" /> : (
        <>
          <section class="card stack">
            <h2>Where your sales money went</h2>
            {t.netProfit >= 0 && t.sales > 0 && (
              <PartsBar name="Where your sales money went" format={money} parts={[
                { label: 'What the goods cost you', value: t.cost, color: 'var(--c7)' }, { label: 'Expenses and losses', value: t.expenses + t.losses, color: 'var(--c2)' }, { label: 'Yours to keep', value: t.netProfit, color: 'var(--c3)' },
              ]} />
            )}
            <details open={t.netProfit < 0}>
              <summary>See how it adds up</summary>
              <Line label="Total Sales" note="Money in from selling" value={t.sales} strong />
              <Line label="What the goods cost you" value={t.cost} minus />
              <Line label="Gross Profit" note="Before expenses" value={t.grossProfit} strong />
              <Line label="Expenses" value={t.expenses} minus />
              {t.losses > 0 && <Line label="Testers, damaged & expired" value={t.losses} minus />}
              <div class={`row sum net ${t.netProfit < 0 ? 'bad' : ''}`}><span class="grow">{t.netProfit < 0 ? 'Net Loss' : 'Net Profit'}</span><b class="nowrap">{money(t.netProfit)}</b></div>
            </details>
            {t.personal > 0 && <p class="small muted">Personal use: {money(t.personal)} at cost price. It is not taken off your profit.</p>}
            {!lookOnly && <a class="btn full" href="#/more/expenses">See or add expenses</a>}
          </section>
          <section class="card stack">
            <h2>How customers paid</h2>
            <PartsBar name="How customers paid" format={money} parts={[
              { label: 'Cash', value: t.cash, color: 'var(--chart-cash)' }, { label: 'MoMo', value: t.momo, color: 'var(--chart-momo)' }, { label: 'Pay later', value: t.credit, color: 'var(--chart-credit)' },
            ]} />
            {t.repaid > 0 && <p class="small muted">Customers also paid back {money(t.repaid)} of old credit.</p>}
          </section>
          <section class="card stack">
            <div class="row"><h2 class="grow">Top Sellers</h2><a class="btn plain" href="#/reports/best">See all</a></div>
            <NameBars format={(v) => `${v} sold`} rows={[...report.top].sort((a, b) => b.units - a.units || b.sales - a.sales).slice(0, 5)
              .map((i) => ({ key: i.key, name: fullName(i.name, i.label), value: i.units, color: 'var(--c5)' }))} />
          </section>
          {report.categories.length > 1 && (
            <section class="card stack">
              <h2>Sales by category</h2>
              <NameBars format={money} rows={report.categories.slice(0, 8).map((c) => ({ key: c.id, name: c.name, value: c.sales, color: colorOf(c.id) }))} />
            </section>
          )}
          {buckets.length > 1 && (
            <section class="card stack">
              <h2>Items sold, {words.toLowerCase()}</h2>
              <Columns name="Items sold" format={items} color="var(--c7)" points={buckets.map((b) => ({ label: labelOf(b.start), title: titleOf(b.start), value: b.units }))} />
              <details>
                <summary>See all the numbers</summary>
                <table class="numbers">
                  <thead><tr><th>{{ day: 'Day', week: 'Week', month: 'Month' }[step]}</th><th>Sales</th><th>Profit</th><th>Items</th></tr></thead>
                  <tbody>{buckets.filter((b) => b.units || b.sales || b.profit).map((b) => <tr key={b.start}><td>{titleOf(b.start).replace('Week of ', '')}</td><td>{money(b.sales)}</td><td>{money(b.profit)}</td><td>{b.units}</td></tr>)}</tbody>
                </table>
                <p class="small muted">Profit here is before expenses.</p>
              </details>
            </section>
          )}
          {days >= 7 && (
            <section class="card stack">
              <h2>Best days of the week</h2>
              <Columns best
                name="Average sales for each day of the week" unit={100} color="var(--c2)" format={(v) => `${money(v)} on average`}
                points={report.weekdays.map((value, i) => ({ label: WEEKDAYS[i]!.slice(0, 3), title: WEEKDAYS[i]!, value }))}
              />
            </section>
          )}
        </>
      )}
    </>
  );
}

/** Only what needs her attention now. Nothing to do shows one calm line. */
function Todo() {
  const lookOnly = useLookOnly();
  const today = useToday();
  const { expiryNear } = useSettings();
  const list = useLive(async () => {
    const { items } = await loadCatalog();
    const [low, expiry, slow, customers] = await Promise.all([restockRows(today), expiringSoon(items, expiryNear, today), notSelling(items, 30, today), customerRows(today)]);
    return ([
      [low.length, 'to restock', '#/reports/low', 'stock', 'orange'], [expiry.length, 'expiring soon', '#/reports/expiry', 'clock', 'red'],
      [slow.length, 'not selling', '#/reports/slow', 'down', 'violet'], [customers.filter((c) => c.overdue).length, 'overdue to pay', '#/customers', 'customers', 'yellow'],
    ] as [number, string, string, IconName, string][]).filter(([n, , href]) => n > 0 && !(lookOnly && href === '#/customers'));
  }, [today, expiryNear, lookOnly]);
  if (!list) return null;
  if (!list.length) return <div class="card row"><span class="ico green"><Icon name="check" /></span><span class="grow">Nothing needs your attention today.</span></div>;
  return (
    <>
      <h2>Needs your attention</h2>
      <div class="todo">
        {list.map(([n, words, href, icon, tone]) => <a key={href} class="card" href={href}><span class={`ico ${tone}`}><Icon name={icon} size={20} /></span><span class="small"><b>{n}</b>{words}</span></a>)}
      </div>
    </>
  );
}

function MoneyNow() {
  const lookOnly = useLookOnly();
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
      {lookOnly ? <><Line label="Customers owe the shop" value={now.credit} /><Line label="The shop owes suppliers" value={now.owed} /></> : (
        <>
          <a class="row sum" href="#/customers"><span class="grow">Customers owe you</span><b>{money(now.credit)}</b><Icon name="next" size={18} /></a>
          <a class="row sum" href="#/more/suppliers"><span class="grow">You owe suppliers</span><b>{money(now.owed)}</b><Icon name="next" size={18} /></a>
        </>
      )}
    </section>
  );
}

export function TopSellers() {
  const [from, to] = useRange();
  const report = useLive(async () => (from > to ? null : rangeReport(from, to)), [from, to]);
  const [by, setBy] = useState<'units' | 'profit'>('units');
  const [limit, setLimit] = useState(10);
  const list: TopItem[] = [...(report?.top ?? [])].sort((a, b) => b[by] - a[by] || b.sales - a.sales);
  const most = Math.max(1, ...list.map((i) => i[by]));
  return (
    <>
      <RangePicker />
      <Chips label="Rank by" even value={by} onPick={setBy} options={[['units', 'Most sold'], ['profit', 'Most profit']]} />
      {report && !list.length && <Empty title="No sales in these days" />}
      {list.length > 0 && (
        <ol class="list">
          {list.slice(0, limit).map((i, n) => (
            <li key={i.key} class="item rank">
              <span class="row"><span class="grow bold"><span class={`medal ${n === 0 ? 'first' : ''}`}>{n + 1}</span>{fullName(i.name, i.label)}</span><b class="nowrap">{by === 'units' ? `${i.units} sold` : money(i.profit)}</b></span>
              <span class="track" aria-hidden="true"><span style={{ width: `${Math.max(0, (i[by] / most) * 100)}%`, background: by === 'units' ? 'var(--c5)' : 'var(--c3)' }} /></span>
              <span class="small muted">{by === 'units' ? `${money(i.profit)} profit` : `${i.units} sold`} · {money(i.sales)} in sales</span>
            </li>
          ))}
        </ol>
      )}
      {list.length > limit && <button class="btn full" onClick={() => setLimit(limit + 10)}>Show more</button>}
    </>
  );
}
