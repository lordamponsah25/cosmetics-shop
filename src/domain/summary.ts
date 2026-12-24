export interface DaySummary {
  shop: string;
  day: string;
  count: number;
  /** amounts already written as money; '' leaves the line out */
  sales: string;
  cash: string;
  momo: string;
  credit: string;
  repaid: string;
  expenses: string;
  net: string;
  top: string;
  low: number;
}

/** A short text for WhatsApp or SMS. */
export function daySummary(s: DaySummary): string {
  return [
    `${s.shop} - ${s.day}`,
    `Sales: ${s.sales} (${s.count} ${s.count === 1 ? 'sale' : 'sales'})`,
    `Cash: ${s.cash}`,
    `MoMo: ${s.momo}`,
    s.credit && `Pay later: ${s.credit}`,
    s.repaid && `Old credit paid: ${s.repaid}`,
    s.expenses && `Expenses: ${s.expenses}`,
    `Net profit: ${s.net}`,
    s.top && `Best seller: ${s.top}`,
    s.low > 0 && `To restock: ${s.low} ${s.low === 1 ? 'item' : 'items'}`,
  ].filter(Boolean).join('\n').replace(/\u00a0/g, ' ');
}
