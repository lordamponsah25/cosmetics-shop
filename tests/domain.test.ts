import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { pickBatches, sellingPace, sliceAllocations } from '../src/domain/batches';
import { addDays, daysBetween, localDay, showDay } from '../src/domain/dates';
import { allocate, cartTotals, discountOn, money, parseMoney, refundFor } from '../src/domain/money';

describe('money', () => {
  it('reads typed prices exactly', () => {
    expect(parseMoney('45')).toBe(4500);
    expect(parseMoney('45.5')).toBe(4550);
    expect(parseMoney(' 1,200.50 ')).toBe(120050);
    expect(parseMoney('.5')).toBe(50);
    expect(parseMoney('19.99')).toBe(1999);
    expect(parseMoney('1.15')).toBe(115); // 1.15 * 100 is 114.99999999999999 with decimals
    expect(parseMoney('0')).toBe(0);
    expect(parseMoney('15,50')).toBe(1550);
    expect(parseMoney('1,5')).toBe(150);
    expect(parseMoney('1,500')).toBe(150000);
  });
  it('refuses unclear prices', () => {
    for (const bad of ['', '.', 'abc', '-5', '1.234', '12,34,5', '1.2.3', '99999999999']) expect(parseMoney(bad)).toBeNull();
  });
  it('shows cedis', () => {
    expect(money(4500)).toBe('GH₵\u00a045.00');
    expect(money(123456789)).toBe('GH₵\u00a01,234,567.89');
    expect(money(-5)).toBe('-GH₵\u00a00.05');
  });
  it('splits amounts without losing a pesewa', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(100, [0, 0])).toEqual([0, 0]);
    for (let n = 1; n < 300; n++) {
      const parts = allocate(n * 7, [n, 13, 999, 1]);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(n * 7);
      expect(parts.every((p) => Number.isInteger(p) && p >= 0)).toBe(true);
    }
  });
  it('limits discounts to the price', () => {
    expect(discountOn(1000, { kind: 'percent', value: 15 })).toBe(150);
    expect(discountOn(999, { kind: 'percent', value: 50 })).toBe(500);
    expect(discountOn(1000, { kind: 'amount', value: 5000 })).toBe(1000);
    expect(discountOn(1000, { kind: 'percent', value: 500 })).toBe(1000);
    expect(discountOn(1000, null)).toBe(0);
  });
  it('totals a cart with item and cart discounts', () => {
    const t = cartTotals(
      [
        { variantId: 'a', qty: 3, unitPrice: 333, discount: { kind: 'amount', value: 100 } },
        { variantId: 'b', qty: 1, unitPrice: 1001 },
      ],
      { kind: 'percent', value: 10 },
    );
    expect(t.subtotal).toBe(2000);
    expect(t.total).toBe(1710);
    expect(t.subtotal - t.discount).toBe(t.total);
    expect(t.lines.reduce((s, l) => s + l.total, 0)).toBe(t.total);
  });
  it('refunds in parts add up to the amount paid', () => {
    expect(refundFor(1000, 3, 0, 1) + refundFor(1000, 3, 1, 1) + refundFor(1000, 3, 2, 1)).toBe(1000);
  });
});

describe('local dates', () => {
  it('tests run far from UTC', () => {
    expect(new Date(2026, 11, 24).getTimezoneOffset()).toBe(-780);
  });
  it('uses the phone day on both sides of midnight', () => {
    expect(localDay(new Date(2026, 11, 31, 23, 59, 59))).toBe('2026-12-31');
    expect(localDay(new Date(2027, 0, 1, 0, 0, 1))).toBe('2027-01-01');
  });
  it('counts days across months, leap days and clock changes', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(daysBetween('2026-01-01', '2027-01-01')).toBe(365);
    let day = '2026-01-01';
    for (let i = 0; i < 365; i++) day = addDays(day, 1);
    expect(day).toBe('2027-01-01');
  });
  it('shows DD/MM/YYYY', () => expect(showDay('2026-12-04')).toBe('04/12/2026'));
});

describe('batches', () => {
  const b = (id: string, qtyLeft: number, expiresOn: string, boughtOn = '2026-01-01') => ({ id, qtyLeft, expiresOn, boughtOn, unitCost: 100 });
  const ids = (p: ReturnType<typeof pickBatches>) => p.allocations.map((a) => `${a.batchId}${a.qty}`);
  it('sells the earliest expiry first and undated stock last', () => {
    const list = [b('none', 5, ''), b('late', 5, '2027-06-01'), b('soon', 2, '2027-01-10')];
    expect(ids(pickBatches(list, 9, '2026-12-24'))).toEqual(['soon2', 'late5', 'none2']);
  });
  it('uses the older purchase when expiry is the same', () => {
    expect(ids(pickBatches([b('new', 1, '', '2026-05-01'), b('old', 1, '', '2026-02-01')], 1, '2026-12-24'))).toEqual(['old1']);
  });
  it('touches expired stock only when nothing else is left', () => {
    const list = [b('old', 5, '2026-12-23'), b('ok', 1, '2026-12-24')];
    expect(pickBatches(list, 1, '2026-12-24')).toMatchObject({ usesExpired: false, short: 0 });
    expect(pickBatches(list, 2, '2026-12-24')).toMatchObject({ usesExpired: true, short: 0 });
    expect(ids(pickBatches(list, 1, '2026-12-24', 'first'))).toEqual(['old1']);
  });
  it('reports what is missing', () => expect(pickBatches([b('a', 2, '')], 5, '2026-12-24').short).toBe(3));
  it('returns the right part of a sale', () => {
    const sold = [{ batchId: 'a', qty: 2, unitCost: 1 }, { batchId: 'b', qty: 3, unitCost: 2 }];
    expect(sliceAllocations(sold, 1, 2)).toEqual([{ batchId: 'a', qty: 1, unitCost: 1 }, { batchId: 'b', qty: 1, unitCost: 2 }]);
  });
  it('judges selling pace', () => {
    expect(sellingPace(0, 5, 30)).toBe('none');
    expect(sellingPace(1, 10, 30)).toBe('slow');
    expect(sellingPace(10, 10, 30)).toBeNull();
    expect(sellingPace(0, 0, 30)).toBeNull();
  });
});

describe('colours', () => {
  it.each([['light', ':root {'], ['dark', "[data-theme='dark'] {"]])('text is readable in the %s look (WCAG AA)', (_, start) => {
    const css = readFileSync('src/ui/styles.css', 'utf8');
    const block = (from: string) => css.slice(css.indexOf(from), css.indexOf('}', css.indexOf(from)));
    const lum = (token: string) => {
      const find = (text: string) => new RegExp(`--${token}:\\s*#([0-9a-f]{6})`).exec(text)?.[1];
      const hex = find(block(start)) ?? find(block(':root {'))!;
      const [r, g, b] = [0, 2, 4].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const softs = ['plum-soft', 'blue-soft', 'orange-soft', 'violet-soft', 'warn-soft', 'good-soft', 'danger-soft'];
    const pairs: [string, string, number?][] = [
      ['ink', 'bg'], ['ink', 'card'], ['muted', 'bg'], ['muted', 'card'], ['plum', 'bg'], ['plum', 'card'], ['plum', 'plum-soft'],
      ['on-plum', 'plum'], ['on-cash', 'cash'], ['on-momo', 'momo'], ['danger', 'card'], ['danger', 'bg'], ['danger', 'danger-soft'],
      ['warn', 'warn-soft'], ['good', 'good-soft'], ['good', 'card'], ['muted', 'plum-soft'], ['warn', 'card'],
      ['on-hero', 'brand'], ['on-hero', 'brand-2'], ['on-hero', 'hero'], ['hero-muted', 'hero'], ['on-hero', 'toast'],
      ...softs.map((s): [string, string] => ['ink', s]),
      ['field', 'card', 3], ['field', 'bg', 3], ['focus', 'bg', 3], ['hero-sales', 'hero', 3], ['hero-profit', 'hero', 3],
    ];
    for (const [a, b, least = 4.5] of pairs) {
      const [x, y] = [lum(a), lum(b)];
      expect((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05), `${a} on ${b}`).toBeGreaterThanOrEqual(least);
    }
  });
});
