# Loyverse POS link

When staff mark an app order **مكتمل** on the order board, the Worker sends it to Loyverse as a sale receipt. Sales reports and the card terminal's settlement then match without anyone typing the order into the till.

## Setup (Loyverse)

1. **Integrations → Access tokens**: create a token (no expiry).
2. **Settings → Payment types**: add a type named **تطبيق** (type "Other").
3. **Items**: give each item the same name it has in the app. Matching ignores diacritics, hamza forms (أ/إ/ا), ة/ه, ى/ي and extra spaces. An item with origins (e.g. إثيوبي) matches a Loyverse variant with that option value, or an item named "<item> <origin>". Otherwise the origin goes in the line note.
4. The delivery fee goes on the till's **توصيل** item when there is one.
5. Add an item named **طلب تطبيق** with a variable price. It carries the delivery fee and any app item without a match, with the real name in the line note. Without it, an order with an unmatched item is **not sent** (logged as `loyverse.unmatched`) rather than sent with a wrong total.

## Setup (Cloudflare)

Workers & Pages → hollow-rewards → Settings → Variables and Secrets → add the **secret** `LOYVERSE_ACCESS_TOKEN`. No redeploy of the code is needed to change it, but the code itself must be deployed first.

Optional vars: `LOYVERSE_STORE_ID` (only with several stores), `LOYVERSE_PAYMENT_TYPE_NAME` (default تطبيق), `LOYVERSE_WALLET_PAYMENT_TYPE_NAME` (puts the in-app balance part on its own payment type), `LOYVERSE_FALLBACK_ITEM_NAME` (default طلب تطبيق).

Then open **المبيعات والإحصاءات → ربط الكاشير → فحص الربط** to see that the payment type is found and which menu items match.

## Behaviour

- Receipt totals equal the app total to the halala. Order-level discounts (free drink, gift cups, coupon) come off the dearest units first, so a free drink shows as one drink at 0. Menu discounts are already in the line prices.
- Receipt `order` is `تطبيق #<number>`, the note has the fulfilment type and customer name, and the date is the completion time.
- Retries: up to 3 tries on 429/5xx. A request with no answer is not retried, to avoid a double receipt. Failures are logged as `loyverse.failed`.
- **Staff must stop entering app orders by hand in the till**, or they are counted twice.
- Not covered yet: refunds or cancellations after completion. Do those in Loyverse directly.

## Stock (المخزون من الكاشير)

Items with **تعقب المخزون** (Track stock) on in Loyverse take their count from the till. The count is changed in Loyverse only: the app shows it on the stock page with «من الكاشير» and refuses edits (`STOCK_FROM_LOYVERSE`).

- What the app sells from = the till's balance − what app orders hold that the till doesn't know yet: open orders, and completed orders whose receipt isn't confirmed in Loyverse yet (for at most 15 minutes). Negative balances count as 0, fractions round down, the cap is 9999.
- Matching is by name, like receipts. Phase 1 covers items **without** origins. When the Loyverse item has several variants (e.g. «وافل بيكان» / «وافل تمر»), the app item takes the variant whose value is its name, or a whole word of it; when none or several fit, it isn't linked. Receipts use the same variant. Items with origins stay as they are (see `docs/LOYVERSE_INVENTORY_PLAN.md`, phase 2).
- Switching tracking off in Loyverse puts the item back to «بدون عدد» in the app.
- Updates: right after a receipt lands, on Loyverse's `inventory_levels.update` webhook, every 5 minutes from the cron, and from **ربط الكاشير → مزامنة المخزون الآن**.
- A Loyverse answer in an unexpected shape changes nothing (`LOYVERSE_BAD_INVENTORY`). A tracked item with no balance in the store is left as it was.
- **Manual override** (admin only): when the till's number reads wrong in the app, **تعديل يدوي** on the item (stock page) sets the count by hand (`POST /api/admin/menu/:id/stock-override { quantity }`, `stock_source = 'override'`). Orders take from it like any counted item and staff can top it up, but the sync no longer changes it; it only records the till's balance, shown as «يدوي · الكاشير: N». **رجّعه للكاشير** (`{ quantity: null }`) hands it back and re-reads the till at once.

Setup:

1. Apply `supabase/migrations/20261203000000_loyverse_stock.sql`, then `supabase/migrations/20261209000000_loyverse_stock_override.sql`, to the database (see the production safety note in the README).
2. Cloudflare secret `LOYVERSE_WEBHOOK_SECRET`: a long random string (`openssl rand -hex 24`). It is the last part of the webhook URL `https://<APP_URL>/api/integrations/loyverse/stock/<secret>`. A call to that URL only makes the app re-read the balances from the Loyverse API (the body is not read), so a leaked URL can at most cause extra reads, and the route is rate-limited.
3. Deploy, then **ربط الكاشير → فحص الربط**, then **تفعيل التحديث الفوري** (registers the webhook in Loyverse once).

Logs: `menu.stock_override`, `menu.stock_override_off`, `loyverse.stock_synced`, `loyverse.stock_failed`, `loyverse.webhook`, `loyverse.webhook_failed`, `loyverse.after_receipt_failed`.
