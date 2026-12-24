# Edge cases checked

**Test** = an automatic test that runs before every publish. **Browser** = done by hand in the built app in a desktop browser at phone size. **Phone** = needs a real phone; the steps are in [PHONE-TEST.md](PHONE-TEST.md).

| What | How it was checked | Result |
|---|---|---|
| Opens from cold without internet | Browser, with the server switched off | Works. **Phone** steps 3 to 5 for Airplane Mode |
| Update from Milestone 2 keeps every record | Test, and Browser with a filled practice shop | Same number of records in every table, plus a safety copy |
| Add, take off shelf, bring back, delete and purge products | Test | Old sales and totals never change |
| Several batches with different expiry dates | Test | Earliest expiry goes first, each at its own cost |
| Expired stock | Test | Sold only after a warning |
| Undo and cancelled sales | Test | The exact batches and money go back; a later refund leaves the cash box that day |
| Part cash, part MoMo | Test | Refuses amounts that do not add up |
| Part payments on credit | Test | Oldest due date first; no overpaying; a return lowers the debt first |
| Closing check: cash, MoMo, credit, expenses | Test and Browser | Cash and MoMo apart; next check starts from what was left in the box |
| Helper Mode hides cost, supplier, profit and debts | Browser, 25 addresses typed directly | Blocked screens never open |
| PIN, wrong tries, rescue code | Test and Browser | Slows down guessing; the PIN is never stored as typed |
| Locks when left alone | Browser | A half-finished sale or form is still there after unlocking |
| Pesewa rounding | Test | Split amounts always add up exactly |
| Days and midnight | Test, with the clock set far from Ghana | Uses the phone's own day |
| Backup and restore | Test | Every record returns; damaged or foreign files are refused; the PIN is not in the file |
| Reading barcodes | Test with blurred, tilted-light pictures; Browser with a pretend camera | Reads them. **Phone** step I for a real camera |
| Readable text in light and dark | Test | WCAG AA in both |
| Two phones sell without internet, then share | Test with a bad line; **Phone** trial on Android and iPhone ([TRIAL.md](TRIAL.md)) | Every sale counted once |
| Roles, removing a phone, recovery code | Test and phone trial | A helper's phone never receives costs; a removed phone is emptied |
| The sharing service, or a phone, is dishonest | Test | It cannot read records, empty a phone, or change prices |
| Fits a 360px phone, normal and large text | Browser, 27 screens and 15 pop-up sheets | No sideways scrolling; buttons at least 48px |
