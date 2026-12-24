import type { Day } from './dates';

export interface CreditLike {
  kind: 'sale' | 'payment' | 'void' | 'return';
  amount: number;
  saleId: string;
  dueOn: Day | '';
  at: number;
}

export interface Debt {
  saleId: string;
  dueOn: Day | '';
  at: number;
  left: number;
}

/**
 * Which credit sales are still unpaid. Cancelled sales and returns come off their own sale;
 * payments clear the earliest due date first, then sales without a due date.
 */
export function openDebts(entries: CreditLike[]): Debt[] {
  const debts = entries.filter((e) => e.kind === 'sale').map((e): Debt => ({ saleId: e.saleId, dueOn: e.dueOn, at: e.at, left: e.amount }));
  let paid = 0;
  for (const e of entries) {
    if (e.kind === 'sale') continue;
    let off = -e.amount;
    if (e.kind !== 'payment') {
      const own = debts.find((d) => d.saleId === e.saleId);
      const used = Math.min(own?.left ?? 0, off);
      if (own) own.left -= used;
      off -= used;
    }
    paid += off;
  }
  debts.sort((a, b) => (a.dueOn || '9999').localeCompare(b.dueOn || '9999') || a.at - b.at);
  for (const d of debts) {
    const used = Math.min(d.left, paid);
    d.left -= used;
    paid -= used;
  }
  return debts.filter((d) => d.left > 0);
}

/** What to ask for: the part that is overdue, or else the part due next, or else everything. */
export function reminderFor(debts: Debt[], today: Day): { amount: number; dueOn: Day | ''; overdue: boolean } {
  const sum = (list: Debt[]) => list.reduce((s, d) => s + d.left, 0);
  const late = debts.filter((d) => d.dueOn && d.dueOn < today);
  if (late.length) return { amount: sum(late), dueOn: late[0]!.dueOn, overdue: true };
  const next = debts.find((d) => d.dueOn)?.dueOn ?? '';
  return { amount: sum(next ? debts.filter((d) => d.dueOn === next) : debts), dueOn: next, overdue: false };
}

export function reminderText(p: { name: string; shop: string; owes: string; dueOn: string; overdue: boolean }): string {
  const hello = `Hello ${p.name}, this is ${p.shop}.`;
  if (!p.dueOn) return `${hello} A friendly reminder that your balance is ${p.owes}. Please pay when you can. Thank you!`;
  return p.overdue
    ? `${hello} A friendly reminder that your balance of ${p.owes} was due on ${p.dueOn}. Please let me know when you can pay. Thank you!`
    : `${hello} A friendly reminder that your balance of ${p.owes} is due on ${p.dueOn}. Thank you for your support!`;
}
