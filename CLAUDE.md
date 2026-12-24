# Cosmetics shop PWA: rules for this project

An offline stock and sales app for one non-technical shop owner in rural Ghana. Installed on Android (Chrome) and iPhone (Safari).

## Commands
`npm run dev` · `npm run typecheck` · `npm test` · `npm run build` · `npm run preview`

## Never break these
1. **Offline after first load.** No runtime network calls, CDNs, web fonts, logins or analytics.
2. **Money is integer pesewas** (100 = GH₵ 1.00). Parse and format only through `src/domain/money.ts`. Split amounts with `allocate`, so parts always add up.
3. **Days are local `YYYY-MM-DD` strings** from `src/domain/dates.ts`. Never use `toISOString()` to get a day.
4. **Business records live in IndexedDB.** `localStorage` holds only the practice-shop switch.
5. **Screens never write to the database directly.** Every change is one atomic function in `src/db/ops.ts` (stock and sales) or `src/db/ledger.ts` (expenses, suppliers, customers, gift sets). Restore is in `backup.ts`.
6. **`variant.stock` is a cache** of the sum of its batches' `qtyLeft`. Only `syncStock` writes it.
7. **Past sales never change.** Sale items copy the name, price, cost and batches. Removing or purging a product must not alter old totals.
8. **Schema changes** need a new `this.version(n)` with a `before-update` snapshot, the same pure step in `upgradeBackup`, and a test. Never edit a released version.
9. **The catalogue starts empty.** Practice data lives in a separate database and is never mixed with the real one.
10. **App updates wait for a tap** and never delete data.

## Business rules
- Cost comes from the exact batch sold. Earliest expiry first, undated stock last, expired stock only after a warning.
- Selling more than the app counts is allowed after a warning, and is logged as a correction.
- A cancelled sale corrects the original day's profit; the refund leaves the cash box on the day it is cancelled.
- A customer return is a negative sale dated the day it comes back.
- Net profit = gross profit - expenses - testers, damaged and expired stock. Personal use is shown separately.
- Paying a supplier is not an expense.
- Stock can be paid from shop cash, MoMo, her own money (no shop money moves) or owed to a supplier. A purchase shares its id with its batch.
- Credit counts as a sale on the day. Payments later are not new sales. The oldest due debt is paid first.
- A refund first reduces what that customer owes; only the rest is given back.
- A gift set's price is shared between its items by their normal prices, so profit stays true per product.
- Deleting a mistaken expense or payment also removes its cash or MoMo movement, and is written to the change log.

## Screens
- Plain words: Cost Price, Sell Oldest First, Not Selling, Take Off Shelf, Save Backup. No accounting or technical terms.
- A common sale takes 3 taps or fewer. Do not add steps or clutter to the Sell screen.
- Touch targets at least 48px, WCAG AA contrast, never colour alone, no sideways scrolling at 360px.
- Sizes in `rem`, colours from the tokens in `src/ui/styles.css`, and `prefers-reduced-motion` respected.
- No polling. Keep the bundle small and justify every new dependency.
