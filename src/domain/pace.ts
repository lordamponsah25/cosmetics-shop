/** How many days the stock lasts at the present pace. null = no sales to judge by. */
export const daysLeft = (stock: number, sold: number, windowDays: number): number | null =>
  sold > 0 ? Math.max(0, Math.floor((stock * windowDays) / sold)) : null;

/** Enough for about a month, and at least twice the restock warning. */
export const suggestBuy = (stock: number, reorderAt: number, sold: number, windowDays: number): number =>
  Math.max(1, Math.max(reorderAt * 2, Math.ceil((Math.max(0, sold) * 30) / windowDays)) - Math.max(0, stock));

/** Change from one period to the one before, in whole percent. null = nothing to compare with. */
export const changePercent = (now: number, before: number): number | null =>
  before > 0 ? Math.round(((now - before) / before) * 100) : null;

/** Evening is 6 pm to 6 am. Returns when the next change comes, so nothing has to keep checking. */
export function evening(now: Date): { dark: boolean; nextChange: Date } {
  const h = now.getHours();
  const dark = h >= 18 || h < 6;
  const day = now.getDate() + (h >= 18 ? 1 : 0);
  return { dark, nextChange: new Date(now.getFullYear(), now.getMonth(), day, dark ? 6 : 18, 0, 1) };
}
