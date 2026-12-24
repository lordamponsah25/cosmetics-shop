# Nhyira Beauty and Care: setup and handover guide

The app is at **https://lordamponsah25.github.io/cosmetics-shop/**

Internet is needed only to install the app, to receive updates, and to share between phones. Selling, stock, reports and backups to the phone work without it.

## 1. Install on Android (Chrome)
1. Open the address in **Chrome**.
2. Tap **Put it on my Home Screen**. If you do not see it, tap the **⋮** menu, then **Install app** or **Add to Home screen**.
3. Close Chrome. Open **Nhyira** from the Home Screen.

## 2. Install on iPhone (Safari)
1. Open the address in **Safari**.
2. Tap **Share** (the square with an arrow), then **Add to Home Screen**, then **Add**.
3. Close Safari. From now on, open **Nhyira** only from the Home Screen.

This matters on iPhone. Safari can erase the records of a website that has not been used for some days, and the Home Screen app keeps its own separate records. Install first, then add products.

**If the app is already on your phone as “My Shop”:** it is the same app. The picture may keep the old name. **Do not delete it to get the new name**, because that erases the records on that phone.

## 3. Check that it works without internet
1. Open the app with internet on and wait about 10 seconds. Then close it fully.
2. Turn on **Airplane Mode**. Check that Wi-Fi is off too.
3. Open the app and make a small sale. Tap **Undo**.

## 4. First day
1. In **More**, **Shop details**, check the shop name.
2. Try **Try Practice Data** in More. It is a separate pretend shop, so nothing can go wrong there.
3. In the real shop, add the 10 products that sell most. Add the rest little by little.
4. If you like, set **Text size & dark mode**, and a PIN in **PIN & Helper Mode**. Write the rescue code on paper and keep it at home. Without the PIN and the rescue code, nobody can open the app.

## 5. The habits that keep the shop safe

**Every evening (2 minutes):** **More**, **Closing check**. Count the cash box, look at the MoMo balance, and save.

**Every Sunday (1 minute):** **More**, **Save Backup**, **Send backup to someone**. Send it by WhatsApp to a family member you trust. The app reminds you after 7 days.

- If you do not share the shop (part 7), the records are **only on this phone**. If it is lost, broken or reset, the last backup is all that is left.
- A backup file has the whole shop in it, including customers’ names and phone numbers. It is not locked by the PIN. Send it only to someone you trust.
- Do not clear Chrome or Safari data, and do not delete the app, before saving a backup.

## 6. Moving to a new phone

If you share the shop, use your recovery code (part 7). If not:

1. On the old phone, make a new backup and send it to yourself.
2. Install the app on the new phone.
3. In **More**, **Save Backup**, **Bring back a backup**, choose the file.
4. Set the PIN again. It stays on each phone and is never in the backup.

Without sharing, use one phone for selling. Two phones do not know about each other's sales.

## 7. One shop on many phones

**Choose the right phone first.** Start on the phone that has your **real records**. The records on every phone that joins are replaced by that shop. A safety copy stays on the joining phone.

### Start (once)
1. On that phone, tap **Update** if the app asks. Then save a backup and send it to someone you trust.
2. **More**, **Phones that share this shop**, **Share this shop**. Type a name for the phone and the set-up word.
3. Tap **Make my recovery code**. Write it on paper and keep it at home.

### Add a phone
1. Install the app on the other phone.
2. Owner: **Add a phone**, then choose what it may do:
   - **Helper:** sells and sees stock. Never gets cost prices, profit, suppliers or debts.
   - **Family:** looks at sales, profit, reports and stock. Changes nothing.
   - **Owner:** can do everything. Only for your own second phone.
3. Other phone: **Join a shop with a code**. Scan the code or type it.
4. If both phones show the same number, the owner taps **Allow**.

### Good to know
- Every phone sells without internet and shares later. Open the app with internet at least once a day, before the closing check.
- If two phones sell the same last item, both sales stay, and the item asks to be counted again.
- **Phone lost?** On another owner phone, remove it. If it was your only owner phone, install the app on a new phone, tap **Join a shop with a code** and type the recovery code. Then remove the lost phone.
- A removed phone gets nothing new, and is emptied the next time it is online. Sales it had not shared are lost. What the person already saw cannot be taken back.
- An old backup cannot be put back while phones share the shop.

## 8. For the person who looks after the app

**It is on GitHub Pages now.** Every push to the `main` branch runs the tests, builds the app and publishes it. If a test fails, nothing is published. Phones then show **A new version is ready**, and nothing changes until **Update** is tapped. Updates keep all records and make a safety copy first when the records change shape.

**Sharing** runs in the shop's own free Cloudflare account, as `cosmetics-shop-service` (folder `server`). It holds only scrambled records. Do not delete it, and do not rename the account's workers.dev name: the phones would stop sharing. `test-shop` in the same account is only the test copy.

**To use Vercel instead:** import the GitHub repository in Vercel and choose the **Vite** preset (build command `npm run build`, output folder `dist`).

**Changing the web address starts an empty shop.** Records belong to one address. Save a backup at the old address first, then bring it back at the new one.

**To run it on a computer:** install Node.js, then run `npm install`, `npm run dev`. Before publishing, run `npm run typecheck`, `npm test` and `npm run build`.

## 9. If something goes wrong

| What you see | What to do |
|---|---|
| The app does not open without internet | Open it once with internet and wait 10 seconds. |
| Forgotten PIN | Type the 8-number rescue code instead of the PIN. Then set a new PIN. |
| The camera does not open for barcodes | Allow the camera for this app in the phone settings, or type the numbers. |
| The cash box does not match | Look for a sale or expense that was not entered. Save the check with a note anyway. |
| "No internet. It is saved here and shared later" | Nothing is lost. Go on selling, and open the app when there is internet. |
| "Update the app on this phone to go on sharing" | Close the app, open it with internet, and tap **Update**. |
| A wrong sale | **Reports**, **Daily sales**, tap the sale, then cancel it. The stock goes back. |
| "Phone storage for this app is almost full" | Save a backup first. Then delete old videos or photos from the phone. |
