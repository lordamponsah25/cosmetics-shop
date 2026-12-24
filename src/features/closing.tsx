import { useState } from 'preact/hooks';
import { closeDay, closingNow, deleteLastClose, expectedIn, recheck, tillChange } from '../db/closing';
import { ShopError } from '../db/ops';
import { db, type Till } from '../db/schema';
import { showDay, showTime } from '../domain/dates';
import { money, parseMoney, plainMoney } from '../domain/money';
import { Badge, Field, Icon, MoneyText, Sheet, Text, ask, attempt, toast, useLive } from '../ui/kit';

const PARTS: [keyof Till, string][] = [
  ['sales', 'From sales'], ['repaid', 'Old credit paid'], ['givenBack', 'Given back to customers'], ['expenses', 'Expenses paid'], ['suppliers', 'Paid to suppliers'],
];
const TillLines = ({ till, start }: { till: Till; start: number | null }) => (
  <>
    {start !== null && <div class="row sum"><span class="grow">At the start</span><span>{money(start)}</span></div>}
    {PARTS.filter(([k]) => till[k]).map(([k, words]) => (
      <div key={k} class="row sum"><span class="grow">{words}</span><span class="nowrap">{till[k]! > 0 ? '+ ' : '− '}{money(Math.abs(till[k]!))}</span></div>
    ))}
  </>
);

export function Match({ counted, expected }: { counted: number; expected: number | null }) {
  if (expected === null) return null;
  const off = counted - expected;
  if (!off) return <Badge kind="good" icon="check">Correct</Badge>;
  return <Badge kind={off < 0 ? 'danger' : 'warn'} icon="warn">{money(Math.abs(off))} {off < 0 ? 'missing' : 'extra'}</Badge>;
}

export function Closing() {
  const now = useLive(() => closingNow(), []);
  const past = useLive(async () => Promise.all((await db.dayCloses.orderBy('at').reverse().limit(30).toArray()).map(recheck)), []);
  const [start, setStart] = useState('');
  const [counted, setCounted] = useState('');
  const [left, setLeft] = useState('');
  const [momo, setMomo] = useState('');
  const [note, setNote] = useState('');
  const [open, setOpen] = useState<Awaited<ReturnType<typeof recheck>> | null>(null);
  if (!now || !past) return null;
  const first = !now.last;
  const startCash = first ? (start.trim() ? parseMoney(start) : 0) : now.last!.leftCash;
  const expected = startCash === null ? null : startCash + tillChange(now.cash);
  const cash = parseMoney(counted);
  const wallet = momo.trim() ? parseMoney(momo) : null;
  const momoExpected = expectedIn(now.momo);
  const save = async () => {
    const ok = await attempt(async () => {
      if (startCash === null) throw new ShopError('Enter the money you started with, like 50 or 50.50.');
      if (cash === null) throw new ShopError('Count the cash in your box and enter it.');
      const leftCash = left.trim() ? parseMoney(left) : cash;
      if (leftCash === null) throw new ShopError('Enter what you leave in the box, like 50 or 50.50.');
      if (momo.trim() && wallet === null) throw new ShopError('Enter your MoMo balance, like 120 or 120.50.');
      await closeDay({ startCash, countedCash: cash, leftCash, countedMomo: wallet, note });
    });
    if (!ok) return;
    toast('Closing check saved. Well done today!');
    for (const clear of [setStart, setCounted, setLeft, setMomo, setNote]) clear('');
    window.scrollTo(0, 0);
  };
  return (
    <>
      <p class="muted">{first ? 'Counting everything since this morning.' : `Counting everything since your last check, ${showDay(now.last!.day)} at ${showTime(now.last!.at)}.`}</p>
      <section class="card stack">
        <div class="row"><span class="ico green"><Icon name="cash" /></span><h2 class="grow">Cash box</h2></div>
        {first && <Field label="Cash you started with today"><MoneyText value={start} onValue={setStart} /></Field>}
        <div>
          <TillLines till={now.cash} start={startCash} />
          <div class="row sum strong"><span class="grow">Should be in the box</span><span class="big nowrap">{expected === null ? '?' : money(expected)}</span></div>
        </div>
        <Field label="Count it. How much is there?"><MoneyText value={counted} onValue={setCounted} /></Field>
        {cash !== null && <div role="status"><Match counted={cash} expected={expected} /></div>}
        <Field label="Leaving in the box for next time" hint="Change this if you take some money home."><MoneyText value={left} onValue={setLeft} placeholder={cash === null ? '0.00' : plainMoney(cash)} /></Field>
      </section>
      <section class="card stack">
        <div class="row"><span class="ico yellow"><Icon name="momo" /></span><h2 class="grow">MoMo</h2></div>
        <div>
          <TillLines till={now.momo} start={now.momo.start} />
          <div class="row sum strong"><span class="grow">{momoExpected === null ? 'MoMo change since then' : 'Should be on MoMo'}</span><span class="big nowrap">{money(momoExpected ?? tillChange(now.momo))}</span></div>
        </div>
        <Field label="MoMo balance on your phone (optional)"><MoneyText value={momo} onValue={setMomo} /></Field>
        {wallet !== null && <div role="status"><Match counted={wallet} expected={momoExpected} /></div>}
        {momoExpected === null && <p class="small muted">Enter it once, and next time the app can check it for you.</p>}
      </section>
      {now.credit !== 0 && <div class="card row"><span class="ico violet"><Icon name="clock" /></span><span class="grow">Sold on credit<br /><span class="small muted">Not in your box yet</span></span><b class="nowrap">{money(now.credit)}</b></div>}
      <Field label="Note (optional)"><Text value={note} onValue={setNote} placeholder="e.g. Gave GH₵ 5 to the driver" /></Field>
      <button class="btn main full" onClick={save}>Save closing check</button>
      {past.length > 0 && (
        <>
          <h2>Past checks</h2>
          <div class="list">
            {past.map((c) => (
              <button key={c.id} class="item" onClick={() => setOpen(c)}>
                <span class="grow"><span class="bold">{showDay(c.day)}</span> <span class="small muted">{showTime(c.at)}</span><br /><Match counted={c.countedCash} expected={expectedIn(c.cash)} /></span>
                <b class="nowrap">{money(c.countedCash)}</b><Icon name="next" size={18} />
              </button>
            ))}
          </div>
        </>
      )}
      {open && (
        <Sheet title={`${showDay(open.day)} at ${showTime(open.at)}`} onClose={() => setOpen(null)}>
          <section class="card">
            <h2>Cash box</h2>
            <TillLines till={open.cash} start={open.cash.start} />
            <div class="row sum strong"><span class="grow">Counted</span><b>{money(open.countedCash)}</b></div>
            <Match counted={open.countedCash} expected={expectedIn(open.cash)} />
            <div class="row sum"><span class="grow">Left in the box</span><span>{money(open.leftCash)}</span></div>
          </section>
          <section class="card">
            <h2>MoMo</h2>
            <TillLines till={open.momo} start={open.momo.start} />
            {open.countedMomo !== null && <><div class="row sum strong"><span class="grow">Balance</span><b>{money(open.countedMomo)}</b></div><Match counted={open.countedMomo} expected={expectedIn(open.momo)} /></>}
          </section>
          {open.late && <p class="small muted">Some sales or payments changed after this check, so it was worked out again.</p>}
          {open.note && <p>{open.note}</p>}
          {open.id === past[0]!.id && <button class="btn danger full" onClick={async () => {
            if (await ask({ title: 'Delete this check?', body: 'Your sales and expenses stay the same. You can then do the check again.', yes: 'Delete', no: 'Keep it', danger: true }) && await attempt(deleteLastClose)) setOpen(null);
          }}>Delete this check</button>}
        </Sheet>
      )}
    </>
  );
}
