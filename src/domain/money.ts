// All amounts are integers in pesewas. 100 pesewas = GH₵ 1.00.

export const DEFAULT_CURRENCY = 'GH₵';
let symbol = DEFAULT_CURRENCY;
export function setCurrency(s: string) {
  symbol = s.trim() || DEFAULT_CURRENCY;
}
export const currency = () => symbol;

/** 123456 -> "1,234.56" */
export function plainMoney(pesewas: number, separator = ','): string {
  const abs = Math.abs(Math.round(pesewas));
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+$)/g, separator);
  return `${pesewas < 0 ? '-' : ''}${whole}.${String(abs % 100).padStart(2, '0')}`;
}

/** 4500 -> "GH₵ 45.00" (with a space that never wraps) */
export function money(pesewas: number): string {
  return `${pesewas < 0 ? '-' : ''}${symbol}\u00a0${plainMoney(Math.abs(pesewas))}`;
}

/** "45", "45.5", "1,200.50", and "45,50" from phones with a comma key -> pesewas. Anything unclear -> null. */
export function parseMoney(text: string): number | null {
  const clean = text.trim().replace(/\s/g, '').replace(/^(\d+),(\d{1,2})$/, '$1.$2');
  if (!/^(\d+|\d{1,3}(,\d{3})+)?(\.\d{0,2})?$/.test(clean) || !/\d/.test(clean)) return null;
  const [whole = '', part = ''] = clean.replace(/,/g, '').split('.');
  const value = Number(whole || '0') * 100 + Number(part.padEnd(2, '0'));
  return Number.isSafeInteger(value) && value <= 1_000_000_000 ? value : null;
}

/** Share `total` in proportion to `weights`; the parts always add up exactly. */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const exact = weights.map((w) => (total * w) / sum);
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((e, i) => ({ i, rest: e - Math.floor(e) })).sort((a, b) => b.rest - a.rest || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    parts[i]! += 1;
    left -= 1;
  }
  return parts;
}

export interface Discount {
  kind: 'amount' | 'percent';
  /** pesewas for "amount", whole percent for "percent" */
  value: number;
}

/** Never more than the amount it applies to. */
export function discountOn(amount: number, d: Discount | null | undefined): number {
  if (!d || d.value <= 0) return 0;
  const off = d.kind === 'percent' ? Math.round((amount * Math.min(d.value, 100)) / 100) : d.value;
  return Math.min(off, amount);
}

export interface CartLine {
  variantId: string;
  /** a gift set; variantId is then '' */
  bundleId?: string;
  qty: number;
  unitPrice: number;
  discount?: Discount | null;
}

export interface CartTotals {
  subtotal: number;
  discount: number;
  total: number;
  lines: { gross: number; discount: number; total: number }[];
}

export function cartTotals(lines: CartLine[], cartDiscount?: Discount | null): CartTotals {
  const first = lines.map((l) => {
    const gross = l.qty * l.unitPrice;
    const discount = discountOn(gross, l.discount);
    return { gross, discount, total: gross - discount };
  });
  const before = first.reduce((s, l) => s + l.total, 0);
  const shares = allocate(discountOn(before, cartDiscount), first.map((l) => l.total));
  const out = first.map((l, i) => ({
    gross: l.gross,
    discount: l.discount + shares[i]!,
    total: l.total - shares[i]!,
  }));
  const subtotal = out.reduce((s, l) => s + l.gross, 0);
  const total = out.reduce((s, l) => s + l.total, 0);
  return { subtotal, discount: subtotal - total, total, lines: out };
}

/** Refund for units returned now, given units returned before. All refunds together equal the amount paid. */
export function refundFor(paid: number, qty: number, returnedBefore: number, returnNow: number): number {
  const upTo = (n: number) => Math.round((paid * n) / qty);
  return upTo(returnedBefore + returnNow) - upTo(returnedBefore);
}
