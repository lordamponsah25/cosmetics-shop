import type { Day } from './dates';

export interface BatchLike {
  id: string;
  qtyLeft: number;
  unitCost: number;
  boughtOn: Day;
  /** '' when the item has no expiry date */
  expiresOn: Day | '';
}

export interface Allocation {
  batchId: string;
  qty: number;
  unitCost: number;
}

export interface Pick {
  allocations: Allocation[];
  /** units that no batch could supply */
  short: number;
  usesExpired: boolean;
}

export const isExpired = (b: { expiresOn: string }, today: Day) => b.expiresOn !== '' && b.expiresOn < today;

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Choose batches: earliest expiry first, undated last, older purchases first on a tie.
 * Expired batches go last by default (a sale must be confirmed first), or first when clearing expired stock.
 */
export function pickBatches(batches: BatchLike[], qty: number, today: Day, expired: 'last' | 'first' = 'last'): Pick {
  const side = expired === 'last' ? 1 : -1;
  const rank = (b: BatchLike) => (isExpired(b, today) ? side : 0);
  const order = batches
    .filter((b) => b.qtyLeft > 0)
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        cmp(a.expiresOn || '9999', b.expiresOn || '9999') ||
        cmp(a.boughtOn, b.boughtOn) ||
        cmp(a.id, b.id),
    );
  const allocations: Allocation[] = [];
  let left = qty;
  let usesExpired = false;
  for (const b of order) {
    if (left <= 0) break;
    const take = Math.min(left, b.qtyLeft);
    allocations.push({ batchId: b.id, qty: take, unitCost: b.unitCost });
    usesExpired ||= isExpired(b, today);
    left -= take;
  }
  return { allocations, short: left, usesExpired };
}

export const costOf = (allocations: Allocation[]) => allocations.reduce((s, a) => s + a.qty * a.unitCost, 0);

/** The allocations covering `qty` units after skipping units already returned. */
export function sliceAllocations(allocations: Allocation[], skip: number, qty: number): Allocation[] {
  const out: Allocation[] = [];
  for (const a of allocations) {
    if (qty <= 0) break;
    const skipped = Math.min(skip, a.qty);
    skip -= skipped;
    const take = Math.min(a.qty - skipped, qty);
    if (take > 0) out.push({ ...a, qty: take });
    qty -= take;
  }
  return out;
}

/** 'none' = nothing sold; 'slow' = at this pace the shelf stock lasts more than 6 months; null = fine. */
export function sellingPace(sold: number, stock: number, windowDays: number): 'none' | 'slow' | null {
  if (stock <= 0) return null;
  if (sold <= 0) return 'none';
  return (stock * windowDays) / sold > 180 ? 'slow' : null;
}
