# Cosmetics shop PWA: rules for this project

An offline stock and sales app for one non-technical shop owner in rural Ghana. Installed on Android (Chrome) and iPhone (Safari).

## Commands
`npm run dev` · `npm run typecheck` · `npm test` · `npm run build` · `npm run preview`

## Never break these
1. **Offline after first load.** No CDNs, web fonts, logins or analytics. The only network calls are in `src/share/engine.ts`, only after the owner turned sharing on, and no screen ever waits for them to sell or look something up.
2. **Money is integer pesewas** (100 = GH₵ 1.00). Parse and format only through `src/domain/money.ts`. Split amounts with `allocate`, so parts always add up.
3. **Days are local `YYYY-MM-DD` strings** from `src/domain/dates.ts`. Never use `toISOString()` to get a day.
4. **Business records live in IndexedDB.** `localStorage` holds only the practice-shop switch.
5. **Screens never write to the database directly.** Every change is one atomic function in `src/db/ops.ts` (stock and sales) or `src/db/ledger.ts` (expenses, suppliers, customers, gift sets, market list), `src/db/closing.ts` (closing check) or `src/db/lock.ts` (PIN, Helper Mode). Restore is in `backup.ts`.
6. **Stock is worked out, never typed over.** The truth is `stockMoves`. Only `settleStock` writes `batch.qtyLeft` and `variant.stock`, `oversold`, `soldCount`, `lastSoldDay`. To change stock, add a movement.
7. **Past sales never change.** Sale items copy the name, price, cost and batches. Removing or purging a product must not alter old totals.
8. **Schema changes** need a new `this.version(n)` with a `before-update` snapshot, the same pure step in `upgradeBackup`, and a test. Never edit a released version.
9. **Never rename the internal name `cosmetics-shop`** (database, backup files). The records on the phones are stored under it. Only the visible name is Nhyira Beauty and Care, "Nhyira" on the Home Screen.
   **The catalogue starts empty.** Practice data lives in a separate database and is never mixed with the real one.
10. **App updates wait for a tap** and never delete data.

11. **The PIN row (`LOCK_KEY` in `settings`) never leaves the phone.** It is left out of backups and kept when restoring. It is a screen lock, not encryption; never promise more.
12. **Helper Mode is an allow-list** in `src/main.tsx` and `more.tsx`. On a helper's own phone it cannot be left. A new screen is hidden from helpers unless it is added there. Never show cost, profit, suppliers or debts when `useHelper()` is true.

## Sharing one shop between phones
Tried on two real phones in a separate test shop. A build has sharing only when `VITE_SHARE_URL` (the address of the service) is set, which `.env.production` does. Nothing is sent until the owner starts it.
- `server/` is the service (Cloudflare Worker with one SQLite Durable Object). `store.ts` holds all its rules and runs in the tests too; `index.ts` only connects it. Check it with `npx tsc --noEmit -p server`. Local test: copy `server/.dev.vars.example` to `.dev.vars`, then `npm run local` in `server`.
- `src/share/seal.ts` scrambles, `src/share/engine.ts` sends and receives, `src/features/phones.tsx` is the screen.
- **The service must never be able to read or invent anything.** Everything is sealed on the phone with the shop, sender and time in `about`. Two keys: `full`, and `open` for what helpers may see. A helper's phone never gets `full`.
- **The service alone can never erase a phone.** A removal note must open with the shop's key. Any other answer erases nothing.
- Roles are fixed to the phone: owner, family (looks only) and helper. `useLookOnly()` hides what family may not do, and `recorder.ts` refuses it. A new screen is hidden from family unless it is allowed in `main.tsx` and `FAMILY_PAGES`.
- A phone says "I have these" (`seen`) only after they are saved. Everything may be sent twice; nothing may count twice.
- Removing a phone does not change the keys. Never promise that it un-sees what it already saw.
- `npm run build:trial` makes the test copy ("TEST Shop"), with `.env.trial`.
- The set-up word, keys, tokens and codes are never committed (`set-up-word.local` is ignored by git), and never go into a web address, a log or a backup.
- `src/db/recorder.ts` sits under every save and writes each change down in the same transaction. `src/db/sharing.ts` combines changes from other phones.
- **A new table or field** needs a decision in `SHARED`: worked out here (`derived`), hidden from helpers (`secret`), or sent to helpers at all (`open`). Tables not listed stay on this phone (PIN, safety copies, this phone's look).
- **Never save a running total that two phones could both change.** Add a record, and add the records up.
- An action that two phones could both do (cancelling a sale) uses ids made from the record, like `v:<sale>`, so it counts once.
- **Costs never reach a helper phone.** The owner's phone fills in the cost of a helper's sale.
- Clashes are repaired in `repair`, only on an owner's phone, and doing it twice must change nothing.
- Whoever delivers changes must send them on in the order they arrived, and must decide from the approved phone, not from the message, whether it came from a helper.
- Test every change to these files with `tests/sharing.test.ts` and `tests/online.test.ts`; `SEEDS=9-40` runs more mixes.

## Business rules
- Cost comes from the exact batch sold. Earliest expiry first, undated stock last, expired stock only after a warning.
- Selling more than the app counts is allowed after a warning, and is logged as a correction. When two phones sell the same last items, both sales stay and the item asks for a count (`oversold`).
- A cancelled sale corrects the original day's profit; the refund leaves the cash box on the day it is cancelled.
- A customer return is a negative sale dated the day it comes back.
- Net profit = gross profit - expenses - testers, damaged and expired stock. Personal use is shown separately.
- Paying a supplier is not an expense.
- Stock can be paid from shop cash, MoMo, her own money (no shop money moves) or owed to a supplier. A purchase shares its id with its batch.
- The closing check counts money by the time it was recorded (`at`), from the last check. What was left in the box is the next start. Only the newest check can be deleted. Past checks are worked out again with `recheck`, because a sale from another phone can arrive late.
- Credit counts as a sale on the day. Payments later are not new sales. The oldest due debt is paid first.
- A refund first reduces what that customer owes; only the rest is given back.
- A gift set's price is shared between its items by their normal prices, so profit stays true per product.
- Deleting a mistaken expense or payment also removes its cash or MoMo movement, and is written to the change log.

## Screens
- Plain words: Cost Price, Sell Oldest First, Not Selling, Take Off Shelf, Save Backup. No accounting or technical terms.
- A common sale takes 3 taps or fewer. Do not add steps or clutter to the Sell screen.
- Touch targets at least 48px, WCAG AA contrast, never colour alone, no sideways scrolling at 360px.
- Every colour token has a light and a dark value; the contrast test covers both. Chart colours are checked for colour-blind readers, and a category keeps its colour.
- Sizes in `rem`, colours from the tokens in `src/ui/styles.css`, and `prefers-reduced-motion` respected.
- No polling. Keep the bundle small and justify every new dependency.
