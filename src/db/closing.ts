// The closing check: what should be in the cash box and on MoMo, against what is really there.
import { localDay, showDay, showTime } from '../domain/dates';
import { money } from '../domain/money';
import { amount, audit, check } from './ops';
import { db, uid, type DayClose, type MoneyMove, type Till } from './schema';

export interface ClosingNow {
  last: DayClose | null;
  since: number;
  cash: Till;
  momo: Till;
  credit: number;
  sales: number;
}

function addUp(moves: MoneyMove[], method: 'cash' | 'momo', start: number | null): Till {
  const t: Till = { start, sales: 0, repaid: 0, givenBack: 0, expenses: 0, suppliers: 0 };
  for (const m of moves) {
    if (m.method !== method) continue;
    if (m.kind === 'sale') t.sales += m.amount;
    else if (m.kind === 'credit') t.repaid += m.amount;
    else if (m.kind === 'expense') t.expenses += m.amount;
    else if (m.kind === 'supplier') t.suppliers += m.amount;
    else t.givenBack += m.amount;
  }
  return t;
}

/**
 * A sale from a phone without internet can arrive after the closing check. Its money was already in the box and
 * counted, so it belongs to that check, never to the next one. A mistake deleted later is taken out the same way.
 */
export async function recheck(c: DayClose): Promise<DayClose & { late: boolean }> {
  const moves = await db.moneyMoves.where('at').between(c.since, c.at, false, true).toArray();
  const [cash, momo] = [addUp(moves, 'cash', c.cash.start), addUp(moves, 'momo', c.momo.start)];
  return { ...c, cash, momo, late: tillChange(cash) !== tillChange(c.cash) || tillChange(momo) !== tillChange(c.momo) };
}

/** Everything since the last closing check, or since this morning the first time. */
export async function closingNow(now = new Date()): Promise<ClosingNow> {
  const last = (await db.dayCloses.orderBy('at').last()) ?? null;
  const since = last ? last.at : new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - 1;
  const [moves, sales] = await Promise.all([
    db.moneyMoves.where('at').above(since).toArray(),
    db.sales.where('day').aboveOrEqual(localDay(new Date(since + 1))).filter((s) => s.at > since && s.status === 'done').toArray(),
  ]);
  return {
    last, since, cash: addUp(moves, 'cash', last ? last.leftCash : null), momo: addUp(moves, 'momo', last ? last.countedMomo : null),
    credit: sales.reduce((s, x) => s + x.credit, 0), sales: sales.reduce((s, x) => s + x.total, 0),
  };
}

export const tillChange = (t: Till) => t.sales + t.repaid + t.givenBack + t.expenses + t.suppliers;
/** null = the starting amount is not known */
export const expectedIn = (t: Till) => (t.start === null ? null : t.start + tillChange(t));

export interface CloseInput {
  /** only asked the first time; later the last check tells */
  startCash: number;
  countedCash: number;
  /** what stays in the box for tomorrow */
  leftCash: number;
  /** the MoMo balance on the phone, or null when she skips it */
  countedMomo: number | null;
  note: string;
}
export function closeDay(input: CloseInput, now = new Date()): Promise<DayClose> {
  return db.transaction('rw', db.dayCloses, db.moneyMoves, db.sales, async () => {
    for (const n of [input.startCash, input.countedCash, input.leftCash, input.countedMomo ?? 0]) amount(n);
    check(input.leftCash <= input.countedCash, 'You cannot leave more in the box than you counted.');
    const { last, since, cash, momo, credit, sales } = await closingNow(now);
    const row: DayClose = {
      id: uid(), day: localDay(now), at: now.getTime(), since, cash: last ? cash : { ...cash, start: input.startCash }, momo,
      countedCash: input.countedCash, leftCash: input.leftCash, countedMomo: input.countedMomo, credit, sales, note: input.note.trim(),
    };
    await db.dayCloses.add(row);
    return row;
  });
}
/** Only the newest one, so the later checks never lose their starting amount. */
export function deleteLastClose() {
  return db.transaction('rw', db.dayCloses, db.auditLog, async () => {
    const last = await db.dayCloses.orderBy('at').last();
    if (!last) return;
    await db.dayCloses.delete(last.id);
    await audit(`Closing check deleted: ${showDay(last.day)} ${showTime(last.at)}, ${money(last.countedCash)} counted`);
  });
}
