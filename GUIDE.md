# My Shop: setup and handover guide

The app is at **https://lordamponsah25.github.io/cosmetics-shop/**

Internet is needed only to install the app and to receive updates. Selling, stock, reports and backups to the phone work without it.

## 1. Install on Android (Chrome)
1. Open the address in **Chrome**.
2. Tap **Put it on my Home Screen**. If you do not see it, tap the **⋮** menu, then **Install app** or **Add to Home screen**.
3. Close Chrome. Open **My Shop** from the Home Screen.

## 2. Install on iPhone (Safari)
1. Open the address in **Safari**.
2. Tap **Share** (the square with an arrow), then **Add to Home Screen**, then **Add**.
3. Close Safari. From now on, open **My Shop** only from the Home Screen.

This matters on iPhone. Safari can erase the records of a website that has not been used for some days, and the Home Screen app keeps its own separate records. Install first, then add products.

## 3. Check that it works without internet
1. Open the app with internet on and wait about 10 seconds. Then close it fully.
2. Turn on **Airplane Mode**. Check that Wi-Fi is off too.
3. Open the app and make a small sale. Tap **Undo**.

## 4. First day
1. In **More**, **Shop details**, type the shop name.
2. Try **Try Practice Data** in More. It is a separate pretend shop, so nothing can go wrong there.
3. In the real shop, add the 10 products that sell most. Add the rest little by little.
4. If you like, set **Text size & dark mode**, and a PIN in **PIN & Helper Mode**. Write the rescue code on paper and keep it at home. Without the PIN and the rescue code, nobody can open the app.

## 5. The habits that keep the shop safe

**Every evening (2 minutes):** **More**, **Closing check**. Count the cash box, look at the MoMo balance, and save.

**Every Sunday (1 minute):** **More**, **Save Backup**, **Send backup to someone**. Send it by WhatsApp to a family member you trust. The app reminds you after 7 days.

- The records are **only on this phone**. If the phone is lost, broken or reset, the last backup is all that is left.
- A backup file has the whole shop in it, including customers’ names and phone numbers. It is not locked by the PIN. Send it only to someone you trust.
- Do not clear Chrome or Safari data, and do not delete the app, before saving a backup.

## 6. Moving to a new phone
1. On the old phone, make a new backup and send it to yourself.
2. Install the app on the new phone.
3. In **More**, **Save Backup**, **Bring back a backup**, choose the file.
4. Set the PIN again. It stays on each phone and is never in the backup.

Use one phone for selling. Two phones do not share records.

## 7. For the person who looks after the app

**It is on GitHub Pages now.** Every push to the `main` branch runs the tests, builds the app and publishes it. If a test fails, nothing is published. Phones then show **A new version is ready**, and nothing changes until **Update** is tapped. Updates keep all records and make a safety copy first when the records change shape.

**To use Vercel instead:** import the GitHub repository in Vercel and choose the **Vite** preset (build command `npm run build`, output folder `dist`).

**Changing the web address starts an empty shop.** Records belong to one address. Save a backup at the old address first, then bring it back at the new one.

**To run it on a computer:** install Node.js, then run `npm install`, `npm run dev`. Before publishing, run `npm run typecheck`, `npm test` and `npm run build`.

## 8. If something goes wrong

| What you see | What to do |
|---|---|
| The app does not open without internet | Open it once with internet and wait 10 seconds. |
| Forgotten PIN | Type the 8-number rescue code instead of the PIN. Then set a new PIN. |
| The camera does not open for barcodes | Allow the camera for this app in the phone settings, or type the numbers. |
| The cash box does not match | Look for a sale or expense that was not entered. Save the check with a note anyway. |
| A wrong sale | **Reports**, **Daily sales**, tap the sale, then cancel it. The stock goes back. |
| "Phone storage for this app is almost full" | Save a backup first. Then delete old videos or photos from the phone. |
