# خطة ربط مخزون لويفرس بتطبيق هولو

> **حالة الملف:** المرحلة الأولى مبرمجة ومختبرة (٣ ديسمبر ٢٠٢٦)، ولم تُنشر بعد. المرحلة الثانية لم تبدأ.
> **تاريخ الكتابة:** ٣ ديسمبر ٢٠٢٦
> **الفرع:**
> `claude/clever-goldberg-he84kl`

هذا الملف مكتوب بحيث يقدر أي شخص، أو أي جلسة جديدة من
Claude
على حساب آخر، يكمل الشغل من نفس النقطة بدون الرجوع للمحادثة الأصلية.

**طريقة القراءة:**
- **الأجزاء ١ إلى ٥ بالعربي:** لك أنت كصاحب المحل. الفكرة، والسيناريوهات، وما عليك أن تفعله.
- **الجزء ٦ بالإنجليزي:** المواصفات البرمجية الكاملة للمبرمج أو للجلسة التي ستنفذ.
- **الجزء ٧:** نص جاهز تنسخه وتلصقه في الحساب الثاني لتكمل.
- **الجزء ٨:** قائمة تتبع التقدم. علّم كل خطوة تنتهي.

---

## ١. القرار النهائي (ما اتفقنا عليه)

1. **لويفرس هو المرجع الوحيد للمخزون.** الكميات تُدخل وتُعدّل في لويفرس فقط.
2. **التطبيق يقرأ فقط.** صفحة المخزون في التطبيق تصير للعرض للأصناف المربوطة، ولا تقبل تعديل العدد.
3. **الرقم المعروض للعميل = رصيد لويفرس − الكميات المحجوزة في طلبات التطبيق التي لم تصل لويفرس بعد.**
4. **السالب يصير صفرًا، والكسور تُقرّب للأدنى.** مثال: ٢٫٧ تصير ٢، و ‎-١ تصير ٠ (نفد).
5. **التحديث:** إشعار فوري من لويفرس عند أي تغيّر، ومعه مزامنة احتياطية كل ٥ دقائق.
6. **الأصناف بدون تتبع مخزون في لويفرس** (مثل اللاتيه) تبقى كما هي الآن: بدون عدد، أو بعدّ يدوي من التطبيق إذا أردت.
7. **المحاصيل** (إثيوبي، برازيلي، كوستاريكي): لكل محصول رصيده المستقل. هذه تُنفّذ في **المرحلة الثانية** بعد نجاح الأولى.

---

## ٢. الوضع الحالي في المشروع (قبل التعديل)

**ما هو موجود ويعمل الآن:**
- عند ضغط «مكتمل» على الطلب في لوحة الطلبات، يُرسل التطبيق الطلب إلى لويفرس كإيصال بيع بنوع الدفع «تطبيق».
- لو كان الصنف في لويفرس مفعّلًا له تتبع المخزون، فإن رصيده في لويفرس **ينقص تلقائيًا** مع هذا الإيصال.
- في التطبيق عدّاد مخزون يدوي لكل صنف: عند الطلب ينقص فورًا، وعند الإلغاء يرجع، وعند الصفر لا يمكن الطلب.
- صفحة «ربط الكاشير» فيها زر «فحص الربط» يعرض الأصناف المتطابقة بالاسم.

**الناقص:**
- مبيعات الكاشير لا تصل للتطبيق. لو بعت ٣ وافل من الكاشير، يبقى التطبيق يعرض العدد القديم.
- التوريد الجديد يجب إدخاله مرتين: في لويفرس وفي التطبيق.

---

## ٣. كيف يعمل النظام بعد التعديل

### الفكرة الأساسية

عندنا رقمان:
- **رصيد لويفرس:** الموجود فعليًا في المحل حسب الكاشير.
- **المحجوز:** قطع طلبها عميل من التطبيق، لكن طلبه لم يصل لويفرس بعد.

**لماذا نطرح المحجوز؟**
طلب التطبيق لا يصل لويفرس إلا عند ضغط «مكتمل». قبل ذلك، لويفرس لا يعرف عنه. لو عرضنا رقم لويفرس كما هو، سيرى عميل آخر أن القطعة متوفرة وهي في الحقيقة محجوزة.

**متى تعتبر القطعة محجوزة؟**
- الطلب ما زال مفتوحًا: جديد، أو قيد التحضير، أو جاهز، أو في الطريق.
- أو الطلب اكتمل قبل أقل من ١٥ دقيقة، والإيصال لم يُؤكَّد وصوله للويفرس بعد. هذا يغطي الثواني التي بين ضغط «مكتمل» ووصول الإيصال، حتى لا يرتفع الرقم مؤقتًا ثم ينزل.

**متى لا تعتبر محجوزة؟**
- الطلب أُلغي: القطعة ترجع، والطلب لم يصل لويفرس أصلًا.
- الإيصال وصل للويفرس: لويفرس خصمها بنفسه، فلا نخصمها مرة ثانية.

### سيناريو يوم كامل: الوافل

| الوقت | ما حدث | رصيد لويفرس | المحجوز | يظهر للعميل |
|---|---|---|---|---|
| ٧:٠٠ | وصل ١٠ وافل وأدخلتها في لويفرس | ١٠ | ٠ | ١٠ |
| ٧:٣٠ | عميل في المحل اشترى ٢ من الكاشير | ٨ | ٠ | ٨ |
| ٨:٠٠ | سارة طلبت ٣ من التطبيق (استلام) | ٨ | ٣ | ٥ |
| ٨:١٠ | الموظف ضغط «مكتمل» على طلب سارة | ٥ | ٠ | ٥ |
| ٨:٢٠ | خالد طلب ٢ من التطبيق | ٥ | ٢ | ٣ |
| ٨:٢٥ | خالد ألغى الطلب | ٥ | ٠ | ٥ |
| ٩:٠٠ | الكاشير باع ٥ لعملاء المحل | ٠ | ٠ | **نفد** |
| ١١:٠٠ | وصلت دفعة جديدة ٦ وأدخلتها في لويفرس | ٦ | ٠ | ٦ |

**تفصيل الخطوات:**
- **٧:٣٠:** لويفرس ينقص الرصيد ويرسل إشعارًا للتطبيق، فيتحدث الرقم خلال ثوانٍ.
- **٨:٠٠:** التطبيق يحجز ٣ فورًا داخل قاعدة البيانات، فلا يقدر عميل آخر يطلبها. رصيد لويفرس يبقى ٨.
- **٨:١٠:** الإيصال يُرسل للويفرس فينقص ٣، وفي نفس الوقت يُلغى الحجز. النتيجة ٥ وليست ٢، يعني لا خصم مرتين.
- **٨:٢٥:** الحجز يرجع، ولا شيء يتغير في لويفرس.
- **٩:٠٠:** يظهر الوافل «نفد»، ولا يمكن إضافته للسلة.
- **١١:٠٠:** تدخل الكمية في لويفرس فقط، فيرجع الوافل للتطبيق تلقائيًا.

### سيناريو المحاصيل (المرحلة الثانية)

| المحصول | رصيد لويفرس | يظهر للعميل |
|---|---|---|
| إثيوبي | ٤ | متوفر |
| برازيلي | ٠ | نفد (مشطوب) |
| كوستاريكي | ٧ | متوفر |

العميل يطلب «في ستين» عادي، لكن البرازيلي لا يمكن اختياره. لو نفدت الثلاثة، يظهر المشروب كله «نفد».

### الحالات الاستثنائية

1. **ضاع إشعار** (مثلًا انقطع الإنترنت): المزامنة كل ٥ دقائق تصحح الرقم. أقصى تأخير ٥ دقائق.
2. **آخر قطعة بيعت في المكانين بنفس اللحظة:** طلب التطبيق يظهر على لوحة الطلبات، والموظف يلغيه أو يتصل بالعميل ويقترح بديلًا. الاحتمال ضعيف جدًا، لكنه ممكن.
3. **فشل إرسال الإيصال** (مثلًا صنف غير مطابق بالاسم): الحجز يبقى ١٥ دقيقة فقط ثم يُفك، والخطأ يظهر في السجلات باسم
`loyverse.unmatched`
أو
`loyverse.failed`
وفي هذه الحالة لويفرس لم يخصم، فيجب تصحيح الرصيد يدويًا في لويفرس.
4. **رصيد سالب أو كسور في لويفرس:** السالب صفر، والكسر يُقرّب للأدنى.
5. **أوقفت تتبع المخزون لصنف في لويفرس:** يرجع الصنف في التطبيق «بدون عدد»، يعني متاح دائمًا.
6. **أوقفت الصنف يدويًا من صفحة المخزون** (زر متوفر / غير متوفر): هذا الزر يبقى شغّالًا كما هو، ومستقل عن العدد. مثال: الآلة خربانة، توقف المشروب حتى لو فيه رصيد.

---

## ٤. ما عليك أنت (صاحب المحل) خطوة بخطوة

### أ) قبل التنفيذ: إعداد لويفرس (حوالي ٢٠ دقيقة)

**الخطوة ١: افتح لوحة لويفرس من الكمبيوتر**
- افتح موقع
`r.loyverse.com`
وسجّل دخول بحساب المالك.

**الخطوة ٢: فعّل تتبع المخزون للأصناف المعدودة فقط**
- من القائمة الجانبية افتح
Items
ثم
Item list
- اضغط على الصنف، مثلًا الوافل.
- انزل إلى قسم المخزون، وفعّل الخيار
Track stock
(في الواجهة العربية اسمه «تعقب المخزون»، وهو مؤكد من صورة شاشة صاحب المحل)
- لا تشغّل خيار «العنصر المركب».
- **فعّله فقط للأشياء المعدودة:** الوافل، الحلا، الكوكيز، المعجنات، المحاصيل.
- **لا تفعّله** للمشروبات المحضّرة مثل اللاتيه والقهوة اليومية.
- احفظ.

**الخطوة ٣: أدخل الكمية الموجودة الآن**
- في نفس صفحة الصنف، اكتب العدد الحالي في خانة
In stock
(في الواجهة العربية اسمها «متوفر»، وتظهر تحت «تعقب المخزون» بعد تشغيله)
- خانة «مخزون منخفض» اختيارية: رقم يُنبهك عنده لويفرس أن الكمية قاربت تخلص.
- اضغط «حفظ» في أسفل الصفحة.
- **ملاحظة:** إذا كانت هذه الخانة غير ظاهرة أو غير قابلة للتعديل في حسابك، فقد تحتاج إضافة إدارة المخزون في لويفرس. صوّر الشاشة وأرسلها، ونحدد البديل.

**الخطوة ٤: طابق الأسماء**
- اسم الصنف في لويفرس لازم يكون نفس اسمه في منيو التطبيق.
- فروق الهمزات، والتاء المربوطة، والألف المقصورة، والتشكيل، والمسافات لا تؤثر. مثال: «كوكيز الشوكولاته» و «كوكيز الشوكولاتة» يعتبران نفس الاسم.
- بعد التنفيذ، زر «فحص الربط» سيعرض لك أي صنف غير مطابق.

**الخطوة ٥ (للمرحلة الثانية فقط): المحاصيل**
- افتح صنف «في ستين» أو أي صنف له محاصيل.
- في قسم الخيارات
Variants
أضف خيارًا لكل محصول: إثيوبي، برازيلي، كوستاريكي.
- اكتب الأسماء بنفس كتابتها في التطبيق.
- أدخل رصيد كل خيار.

**الخطوة ٦: الرمز السري للربط**
- لا تحتاج شيئًا جديدًا. الرمز الحالي الموجود في
Cloudflare
باسم
`LOYVERSE_ACCESS_TOKEN`
يكفي.

### ب) بعد أن يجهز الكود: التشغيل

**الخطوة ٧: أضف رمز الإشعارات في كلاودفلير**
- افتح لوحة
Cloudflare
ثم
Workers & Pages
ثم المشروع
`hollow-rewards`
ثم
Settings
ثم
Variables and Secrets
- اضغط إضافة، واختر النوع
Secret
- الاسم:
`LOYVERSE_WEBHOOK_SECRET`
- القيمة: نص عشوائي طويل يعطيك إياه المبرمج أو جلسة التنفيذ. لا تكتبه في أي محادثة.
- احفظ.

**الخطوة ٨: انشر التحديث**
- من صفحة المشروع في
GitHub
افتح تبويب
Actions
ثم اختر
deploy
ثم اضغط
Run workflow
- أو اطلب ذلك من جلسة التنفيذ.

**الخطوة ٩: افحص الربط**
- في التطبيق افتح: المبيعات والإحصاءات ← ربط الكاشير ← «فحص الربط».
- ستظهر قائمة الأصناف، وبجانب كل صنف مربوط رصيده من لويفرس.
- صحح في لويفرس أي صنف ظاهر عليه علامة تحذير، ثم افحص مرة ثانية.

**الخطوة ١٠: فعّل التحديث الفوري**
- في نفس الصفحة اضغط «تفعيل التحديث الفوري». هذا يسجّل الإشعار في لويفرس تلقائيًا.

**الخطوة ١١: تجربة حقيقية بالوافل (٥ دقائق)**
1. افتح صفحة المخزون في التطبيق وسجّل رقم الوافل. مثلًا ٨.
2. بع قطعة من الكاشير. خلال ثوانٍ يجب أن يصير ٧ في التطبيق.
3. اطلب قطعة من التطبيق بحساب تجربة. يجب أن يصير ٦ في التطبيق، ويبقى ٧ في لويفرس.
4. اضغط «مكتمل» على الطلب. يجب أن يصير ٦ في لويفرس، ويبقى ٦ في التطبيق.
5. اطلب قطعة ثانية ثم ألغها. يجب أن يرجع الرقم كما كان.
6. إذا كل شيء صحيح، الربط جاهز.

**الخطوة ١٢: بلّغ الموظفين بثلاث قواعد**
1. الكميات تُدخل وتُعدّل من لويفرس فقط.
2. طلبات التطبيق لا تُدخل يدويًا في الكاشير، وإلا تُحسب مرتين.
3. إذا ظهر طلب تطبيق لصنف خلص فعليًا، يُلغى الطلب أو يتصل الموظف بالعميل.

---

## ٥. المراحل

| المرحلة | ماذا تشمل | الحالة |
|---|---|---|
| **الأولى** | الأصناف بدون محاصيل: قراءة الرصيد، الحجز، الإشعار الفوري، المزامنة كل ٥ دقائق، صفحة المخزون للعرض، صفحة فحص الربط | مبرمجة ومختبرة، بانتظار النشر |
| **الثانية** | المحاصيل: رصيد مستقل لكل محصول | لم تبدأ |

لا تبدأ المرحلة الثانية قبل أن تعمل الأولى في المحل يومين على الأقل بدون مشاكل.

---

## 6. Technical specification (for the developer / next Claude session)

Everything below is in English on purpose: it is the build spec. Read the whole of parts 1–5 above first for the agreed behaviour.

### 6.0 Ground rules

- Repo: `saud-ux/hollow-qr`. Work on branch `claude/clever-goldberg-he84kl` (or the branch the user names). Do not open a PR unless asked.
- Stack: React 19 + Vite client, Cloudflare Worker (Hono) server, Supabase Postgres. Tests: Vitest + PGlite running the real migrations (`tests/helpers/db.ts`).
- Quality gate before every commit: `pnpm check` (lint, typecheck, test, build).
- **Production database safety:** read `README.md` (Production safety note) and `docs/PHASE1_SECURITY_AND_HANDOFF.md`. Never run `supabase db push` / `db reset` against production. The new migration must be applied to production the same way the previous ones were; ask the owner how before doing it.
- Code style: match the files you touch (short doc comments, Arabic UI strings, `tr()` for bilingual customer text).
- No `nodejs_compat`: web-standard APIs only on the Worker. Wrap `fetch` as `LoyverseClient` already does (method-call `fetch` throws «Illegal invocation» on Workers).

### 6.1 Existing code to build on

| File | What it does now |
|---|---|
| `src/server/pos/loyverse.ts` | `LoyverseClient` (`stores`, `paymentTypes`, `items`, `createReceipt`), `nameKey` Arabic-tolerant matching, `findVariant`, `loadCatalog` + 5-min cache, `buildReceipt`, `pushOrderToLoyverse`, `checkLoyverse` |
| `src/server/routes/staff-orders.ts` | On status → `completed`, runs `pushOrderToLoyverse` in the background. `POST /api/staff/menu/:id/stock` sets the manual count |
| `src/server/routes/admin.ts` | `GET /api/admin/loyverse/check` |
| `src/server/index.ts` | `scheduled()`: every-minute cron (`* * * * *`) runs scheduled broadcasts; hourly cron (`5 * * * *`) runs daily summary + deletions |
| `src/server/platform.ts` | `Bindings` incl. `LOYVERSE_*` vars |
| `src/server/data/repository.ts`, `supabase-repository.ts`, `mappers.ts`, `tests/helpers/pglite-repository.ts` | Repository interface + Supabase and PGlite implementations; `menu_items.stock_quantity` ↔ `stockQuantity` |
| `supabase/migrations/20261016000000_stock_counts.sql` | Adds `menu_items.stock_quantity` (null = not counted, 0..9999) and `order_items.stock_taken`. `place_order` locks counted rows `for update`, rejects with `NOT_ENOUGH_STOCK`, decrements. A trigger on cancellation adds `stock_taken` quantities back and clears `stock_taken` |
| `supabase/migrations/20261018000000_discounts.sql` | Latest `place_order` (still decrements `stock_quantity` for `stock_taken` lines) |
| `src/shared/ordering.ts` | `OrderStatus`, `ACTIVE_STATUSES = new, preparing, ready, out_for_delivery`, `MAX_STOCK`, `isOrderable` |
| `src/client/components/StockCount.tsx` | Staff stepper for the count (+ / − / type / «إيقاف العدّ») |
| `src/client/components/Availability.tsx` | Stock page list (used by `StockPage.tsx` and the order board dialog) |
| `src/client/pages/staff/AdminLoyverse.tsx` | «ربط الكاشير» panel with «فحص الربط» |
| `tests/unit/loyverse.test.ts`, `tests/integration/stock.test.ts` | Existing tests to extend |
| `docs/LOYVERSE.md` | Receipt-link docs; update it at the end |

Key insight: **`stock_quantity` already behaves as "available = balance − held"**, because `place_order` decrements it and cancellation restores it. So the sync does not need a new read path for the menu: it only has to recompute `stock_quantity` from the Loyverse balance minus what is held, atomically, and the whole menu / cart / `place_order` logic keeps working unchanged.

### 6.2 Loyverse API facts — VERIFY FIRST

The docs host (`developer.loyverse.com`) was not reachable from the session that wrote this plan, so the facts below are from memory and **must be checked against https://developer.loyverse.com/docs/ before coding**. If the environment blocks the host, ask the user to allow `developer.loyverse.com` (environment network settings) or to paste the relevant doc sections.

| Need | Expected (verify) |
|---|---|
| Inventory levels | `GET /v1.0/inventory?store_ids=…&variant_ids=…&updated_at_min=…&limit=250&cursor=…` → `{ inventory_levels: [{ variant_id, store_id, in_stock, updated_at }], cursor }`. `in_stock` is a decimal and can be negative |
| Track stock flag | `track_stock` boolean on the **item** (not the variant) in `GET /v1.0/items` |
| Variants | `variants[].variant_id`, `option1_value..option3_value` (already used) |
| Webhooks | `GET /v1.0/webhooks`, `POST /v1.0/webhooks` with `{ url, type: "inventory_levels.update", status: "ENABLED" }`. Payload has `type`, `merchant_id`, `created_at`, `inventory_levels[]` |
| Webhook signing | Unsure whether webhooks created with a personal access token are signed. **Design below does not depend on it** |
| Rate limit | Low hundreds of requests per minute per token (verify); the design uses ≤ 3 requests per sync |
| Plan | Confirm `Track stock` / `In stock` is usable on the owner's plan without the paid Advanced Inventory add-on (owner can check in the back office) |

### 6.3 Phase 1 — items without options

#### 6.3.1 Migration `supabase/migrations/20261203000000_loyverse_stock.sql`

```sql
-- Loyverse stock: for items the till tracks, the count comes from Loyverse.
-- stock_quantity stays the number the app sells from (balance − held), so
-- place_order, the menu and the cart are unchanged.

alter table public.menu_items
  add column stock_source text not null default 'manual'
    constraint menu_items_stock_source check (stock_source in ('manual', 'loyverse')),
  add column loyverse_variant_id text,
  add column loyverse_in_stock numeric,          -- raw balance from the till, for the admin screen
  add column loyverse_synced_at timestamptz;

-- A completed order is "held" until its receipt is confirmed in Loyverse.
alter table public.orders
  add column loyverse_receipt_number text,
  add column loyverse_sent_at timestamptz;

-- p_levels: [{ "menu_item_id": uuid, "variant_id": text, "in_stock": number|null, "tracked": bool }]
-- tracked=false (or in_stock null) turns the item back to manual and uncounted.
create or replace function public.apply_loyverse_stock(p_levels jsonb, p_hold_minutes int default 15)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  lvl record;
  v_held int;
  v_count int := 0;
begin
  for lvl in
    select (e ->> 'menu_item_id')::uuid as menu_item_id,
           e ->> 'variant_id' as variant_id,
           (e ->> 'in_stock')::numeric as in_stock,
           coalesce((e ->> 'tracked')::boolean, false) as tracked
      from jsonb_array_elements(p_levels) e
     order by 1                                   -- fixed lock order, no deadlocks
  loop
    perform 1 from public.menu_items where id = lvl.menu_item_id for update;   -- same lock place_order takes

    if not lvl.tracked or lvl.in_stock is null then
      update public.menu_items
         set stock_source = 'manual', stock_quantity = null,
             loyverse_variant_id = null, loyverse_in_stock = null, loyverse_synced_at = now()
       where id = lvl.menu_item_id and stock_source = 'loyverse';
      continue;
    end if;

    select coalesce(sum(oi.quantity), 0) into v_held
      from public.order_items oi
      join public.orders o on o.id = oi.order_id
     where oi.menu_item_id = lvl.menu_item_id
       and oi.stock_taken
       and (
         o.status in ('new', 'preparing', 'ready', 'out_for_delivery')
         or (o.status = 'completed' and o.loyverse_sent_at is null
             and o.completed_at > now() - make_interval(mins => p_hold_minutes))
       );

    update public.menu_items
       set stock_source = 'loyverse',
           loyverse_variant_id = lvl.variant_id,
           loyverse_in_stock = lvl.in_stock,
           loyverse_synced_at = now(),
           stock_quantity = greatest(least(floor(lvl.in_stock)::int - v_held, 9999), 0)
     where id = lvl.menu_item_id;
    v_count := v_count + 1;
  end loop;
  return jsonb_build_object('ok', true, 'updated', v_count);
end;
$$;

revoke all on function public.apply_loyverse_stock(jsonb, int) from public, anon, authenticated;
grant execute on function public.apply_loyverse_stock(jsonb, int) to service_role;
```

Checks before finalising the SQL:
- Confirm the real column names on `orders` (`status`, `completed_at`) and the status enum values in `20261006000000_online_ordering.sql` / later migrations.
- Confirm the cancellation trigger in `20261016000000_stock_counts.sql` (around line 220) is still the current one and that completed orders keep `stock_taken = true` (they do today: only cancellation clears it).
- Follow the grant/revoke pattern the other `security definer` functions in the repo use.
- Run `node scripts/audit-production-migrations.mjs` / its test (see `.github/workflows/free-functional-sandbox.yml`) so the new file passes the migration audit.

#### 6.3.2 Server: Loyverse client additions (`src/server/pos/loyverse.ts`)

- `LoyverseItem`: add `track_stock?: boolean`.
- `LoyverseClient.inventory(storeId: string, variantIds?: string[])`: pages through `/inventory` (limit 250, cursor, `MAX_PAGES`), returns `Map<variant_id, number>` for that store.
- `LoyverseClient.webhooks()` and `createWebhook(url, type)`. The current `request()` only does GET/POST, which is enough.
- New pure function, unit-tested:

```ts
/** Which menu items the till tracks, and their variant. Items with options are skipped in phase 1. */
export function stockLinks(catalog: Catalog, menu: { id: string; nameAr: string; options: unknown[]; isArchived: boolean }[]):
  { menuItemId: string; variantId: string | null; tracked: boolean }[]
```
  Match with `catalog.byName.get(nameKey(nameAr))` like `findVariant`. `tracked` = item matched, `track_stock === true`, item has exactly one variant (or use the first), menu item has no options.

#### 6.3.3 Server: sync module `src/server/pos/loyverse-stock.ts` (new)

```ts
export async function syncLoyverseStock(deps: { repo; logger; settings; client?; now? }): Promise<{ ok: boolean; updated?: number; error?: string }>
```
1. `catalog = await catalogFor(..., fresh?)` (export `catalogFor` or add a `loadCatalogCached` helper; it already caches 5 min).
2. `menu = await repo.listMenuItems(false)` (same call the admin check uses).
3. `links = stockLinks(catalog, menu)`; tracked variant ids → `client.inventory(catalog.storeId, ids)`.
4. Build `p_levels`, include **untracked items whose current `stock_source = 'loyverse'`** with `tracked:false` so they flip back to manual.
5. `repo.applyLoyverseStock(levels)` → rpc `apply_loyverse_stock`.
6. Log `loyverse.stock_synced` `{ updated, tracked }` or `loyverse.stock_failed` `{ error }`. Never throw.
7. Concurrency guard: a module-level `inFlight` promise so overlapping webhook + cron calls in one isolate share one run.

Repository additions (interface + Supabase + PGlite helper):
- `applyLoyverseStock(levels): Promise<{ updated: number }>`
- `markOrderSentToLoyverse(orderId: string, receiptNumber: string): Promise<void>` (sets `loyverse_receipt_number`, `loyverse_sent_at = now()`)
- `MenuItemRow` gains `stockSource: "manual" | "loyverse"`, `loyverseInStock: number | null`, `loyverseSyncedAt: string | null` (add to the select list in `supabase-repository.ts` line ~70 and to `mappers.ts`).

#### 6.3.4 Server: wiring

- `pushOrderToLoyverse`: after `createReceipt` succeeds, call `repo.markOrderSentToLoyverse(order.id, receipt.receipt_number)` (pass `repo` in deps from `staff-orders.ts`), then `syncLoyverseStock` (cheap; makes the hold release immediately instead of waiting for the webhook).
- Webhook route (new, public, no auth header — Loyverse can't send one):
  `POST /api/integrations/loyverse/webhook/:secret`
  - Compare `:secret` with `env.LOYVERSE_WEBHOOK_SECRET` in constant time; mismatch or unset → `404`.
  - **Do not trust the body.** Treat any delivery as "something changed": `runInBackground(c, syncLoyverseStock(...))` and return `200 {}` at once.
  - Add a rate limit (reuse `API_RATE_LIMITER` pattern) so the URL can't be used to hammer the Loyverse API.
  - Mount it where other public routes are mounted (see `src/server/app.ts` / `routes/public.ts`); `/api/*` is already `run_worker_first`.
- Admin routes in `routes/admin.ts`:
  - `POST /api/admin/loyverse/webhook` — builds `${APP_URL}/api/integrations/loyverse/webhook/${secret}`, lists existing webhooks, creates `inventory_levels.update` if missing, returns `{ created | exists }`. Errors: `LOYVERSE_WEBHOOK_SECRET_MISSING` when the secret is unset.
  - `POST /api/admin/loyverse/stock-sync` — runs `syncLoyverseStock` and returns the result.
  - Extend `checkLoyverse` rows with `{ tracked: boolean, inStock: number | null, available: number | null }`.
- Cron in `src/server/index.ts` `scheduled()`: inside the `EVERY_MINUTE` branch, also run `syncLoyverseStock` when `loyverseSettings(env)` is set and `new Date().getUTCMinutes() % 5 === 0`. Do not add a new cron expression (the branches key off the exact strings).
- `POST /api/staff/menu/:id/stock`: if the item's `stockSource === 'loyverse'`, reject with `409 STOCK_FROM_LOYVERSE` (add the Arabic message where API error codes are mapped on the client: «هذا الصنف عدده من الكاشير. عدّله من لويفرس.»).
- `Bindings`: add `LOYVERSE_WEBHOOK_SECRET?: string`; document it in `.env.example`, `.dev.vars.example`, `docs/LOYVERSE.md`.

#### 6.3.5 Client

- `MenuItem` (staff shape in `src/shared/ordering.ts`): add `stockSource`, `loyverseInStock`, `loyverseSyncedAt` (staff endpoints only; the public menu mapper in `routes/orders.ts` must not expose them).
- `StockCount.tsx`: when `item.stockSource === 'loyverse'` render read-only: the number (or «نفد» at 0), a small badge «من الكاشير», and «آخر تحديث: …» relative time. No stepper, no «إيقاف العدّ», no «حدّد الكمية».
- `Availability.tsx`: the متوفر / غير متوفر toggle stays as is for every item.
- `AdminLoyverse.tsx`:
  - In the item list show `رصيد الكاشير: X — المتاح بالتطبيق: Y` for tracked items, «بدون تتبع» otherwise.
  - Button «تفعيل التحديث الفوري» → `POST /api/admin/loyverse/webhook`.
  - Button «مزامنة المخزون الآن» → `POST /api/admin/loyverse/stock-sync`.
  - Error text for `LOYVERSE_WEBHOOK_SECRET_MISSING`: «أضف السر LOYVERSE_WEBHOOK_SECRET في Cloudflare أول.»

#### 6.3.6 Tests

Unit (`tests/unit/loyverse.test.ts` or a new `loyverse-stock.test.ts`):
- `stockLinks`: tracked / untracked / unmatched / item with options skipped / Arabic name variants match.
- `inventory()` pagination and per-store filtering with a fake transport.
- `syncLoyverseStock`: builds the right `p_levels`, includes flip-back rows, never throws, single-flight.
- Webhook route: wrong secret → 404, unset secret → 404, right secret → 200 and one sync scheduled.

Integration (`tests/integration/stock.test.ts`, PGlite, real migrations) — mirror the scenario table in part 3:
1. Balance 10 → `stock_quantity` 10.
2. Order 3 (open) → apply balance 10 again → 7.
3. Complete the order without `loyverse_sent_at` → still 7 (held ≤ 15 min).
4. Mark sent + apply balance 7 → 7 (not 4: no double deduction).
5. Order 2 then cancel → back to the same number.
6. Balance −1 → 0; balance 2.7 → 2; balance 20000 → 9999.
7. `tracked:false` → `stock_source = 'manual'`, `stock_quantity = null`.
8. Completed > 15 min ago and never sent → not held.
9. Manual items untouched by the function.
10. `POST /api/staff/menu/:id/stock` on a Loyverse item → 409 `STOCK_FROM_LOYVERSE`; manual items still work.
11. `place_order` still rejects with `NOT_ENOUGH_STOCK` past the synced number.

Then `pnpm check`. Optionally run the app (`pnpm dev`) and check the stock page and the admin panel render in Arabic RTL.

#### 6.3.7 Rollout

1. Commit + push the branch. Tell the owner what changed in plain Arabic.
2. Apply the migration to production the way the owner/previous sessions do (ask; see the safety note).
3. Owner adds `LOYVERSE_WEBHOOK_SECRET` (generate with `openssl rand -hex 24`; give it to the owner through a secure channel, never commit it).
4. Deploy (GitHub Actions → deploy → Run workflow, or `pnpm run deploy`).
5. Owner follows part 4-B steps 9–12.
6. Update `docs/LOYVERSE.md` with a «المخزون» section and tick the checklist in part 8.

### 6.5 What was built in phase 1 (2026-12-03)

Implemented as specified in 6.3, with these details/deviations — read this before changing anything:

- Migration `supabase/migrations/20261203000000_loyverse_stock.sql` (not yet applied to production). Function `apply_loyverse_stock(jsonb, int)` uses `set search_path = ''` like the other functions, locks each item row in id order, and skips deleted rows. Grants: service_role only.
- `src/server/pos/loyverse.ts`: `track_stock` on items; `LoyverseClient.inventory(storeId, variantIds)` (batches of 50 ids, pages by cursor, keeps only the shop's store, **throws `LOYVERSE_BAD_INVENTORY` if `inventory_levels` is missing** so a changed API never zeroes the menu); `webhooks()`, `createWebhook()`; `stockLinks()`; `catalogFor` exported; `pushOrderToLoyverse` takes `onSent(receiptNumber)`; `checkLoyverse` rows now carry `id` and `stockTracked`.
- `src/server/pos/loyverse-stock.ts` (new): `syncLoyverseStock` (single-flight per isolate, never throws), `ensureStockWebhook`, `stockWebhookUrl`, `sameSecret`. **A tracked item with no balance returned is skipped, not zeroed** (`missing` in the result).
- `src/server/routes/integrations.ts` (new): `POST /api/integrations/loyverse/stock/:secret`, 404 unless the secret and the token are set and match; body ignored; 1 MB body limit for `/api/integrations/*` in `app.ts`.
- `src/server/routes/admin.ts`: `GET /loyverse/check` adds `stockFromTill`, `tillInStock`, `appStock`, `stockSyncedAt`, `webhookSecretSet`; new `POST /loyverse/stock-sync` and `POST /loyverse/webhook`.
- `src/server/routes/staff-orders.ts`: completion → receipt → `markOrderSentToLoyverse` + sync; `POST /menu/:id/stock` → 409 `STOCK_FROM_LOYVERSE` for till items.
- `src/server/index.ts`: sync inside the every-minute cron when `getUTCMinutes() % 5 === 0`.
- Shared `MenuItem` gained `stockSource` and `stockSyncedAt`; `MenuItemRow` gained `stockSource`, `loyverseInStock`, `loyverseSyncedAt`.
- Client: `StockCount.tsx` shows a read-only `TillCount` for till items; `AdminLoyverse.tsx` shows till vs app stock per item and the two buttons.
- Tests: `tests/integration/loyverse-stock.test.ts` (the part-3 scenario table, 15-minute hold, negative/fraction/cap, staff 409, flip back to manual, grants, webhook route) and `tests/unit/loyverse-stock.test.ts`; one case added to `tests/unit/loyverse.test.ts`.
- **Still unverified:** the Loyverse API facts in 6.2 (docs host unreachable from that session). The code is defensive (bad shapes change nothing), but check the first real sync's result in «ربط الكاشير» and the `loyverse.stock_synced` / `loyverse.stock_failed` logs.
- The UI was not opened in a browser in that session; check the stock page and the till panel on a phone after deploy.

### 6.4 Phase 2 — options (coffee origins)

Only after phase 1 has run cleanly in the shop.

- Options are a jsonb array on `menu_items.options` (`id, nameAr, nameEn, noteAr, noteEn, isAvailable`). Add per-option `stockQuantity` (null = uncounted) and `loyverseVariantId`, set only by `apply_loyverse_stock`.
- `place_order` (latest definition in `20261018000000_discounts.sql`) already validates the chosen `option_id`; extend it to lock the item row, check `option.stockQuantity >= wanted` for that option, decrement it inside the jsonb, and keep `stock_taken` semantics per line. The cancellation trigger must restore per option too (it has `option_id` on `order_items`).
- `apply_loyverse_stock` per option: held = open/unsent lines with that `option_id`.
- `isOrderable` / `stockRoom` on the client: an option with `stockQuantity === 0` is shown struck out; the item is sold out when all options are 0 or unavailable.
- Matching: `optionMatches(variant.option1_value, option.nameAr)` like `findVariant`, plus the "<item> <origin>" separate-item fallback.
- Tests: same table as phase 1, per origin, plus "all origins out → item sold out".

---

## ٧. نص جاهز للحساب الثاني

افتح جلسة جديدة على
claude.ai/code
بالحساب الثاني، واختر المستودع
`saud-ux/hollow-qr`
ثم الصق النص التالي كما هو:

```text
أكمل تنفيذ ربط مخزون Loyverse بتطبيق هولو.
الخطة الكاملة في الملف docs/LOYVERSE_INVENTORY_PLAN.md على الفرع claude/clever-goldberg-he84kl.
1) اسحب الفرع واقرأ الملف كاملًا قبل أي شيء.
2) افتح الجزء 8 (قائمة التتبع) وكمّل من أول خطوة غير معلّمة.
3) تحقق من حقائق Loyverse API في القسم 6.2 قبل كتابة الكود.
4) لا تلمس قاعدة البيانات الحقيقية بدون ما تسألني.
5) بعد كل خطوة: شغّل pnpm check، وحدّث قائمة التتبع في الملف، واعمل commit و push على نفس الفرع.
6) كلّمني بالعربي، وأي كلمة إنجليزية حطها في سطر لحالها.
```

**لو وصلت للحد في منتصف الشغل:** لا تقلق. كل خطوة تنتهي تُرفع على الفرع، والقائمة في الجزء ٨ تقول أين وقفنا. افتح الحساب الثاني والصق نفس النص.

---

## ٨. قائمة تتبع التقدم

> علّم الخطوة بـ
> `[x]`
> عند انتهائها، واكتب التاريخ واسم الحساب أو الجلسة.

**صاحب المحل: إعداد لويفرس**
- [x] تفعيل تتبع المخزون للأصناف المعدودة (صاحب المحل، ٣ ديسمبر)
- [x] إدخال الكميات الحالية (صاحب المحل، ٣ ديسمبر)
- [ ] مطابقة الأسماء مع المنيو
- [x] التأكد أن خانة الرصيد متاحة في باقة لويفرس الحالية (ظاهرة في صورة الشاشة: «تعقب المخزون» و«متوفر»)

**المرحلة الأولى: البرمجة**
- [ ] 6.2 التحقق من حقائق
Loyverse API
- [x] 6.3.1 ملف قاعدة البيانات الجديد + اختباراته
- [x] 6.3.2 إضافات عميل لويفرس + اختبارات الوحدة
- [x] 6.3.3 وحدة المزامنة + دوال المستودع
- [x] 6.3.4 الإشعار الفوري، ومسارات المدير، والمزامنة كل ٥ دقائق، ومنع التعديل اليدوي
- [x] 6.3.5 واجهة صفحة المخزون وصفحة ربط الكاشير
- [x] 6.3.6 كل الاختبارات تنجح (٣٧٤ اختبار)
`pnpm check`
- [x] تحديث
`docs/LOYVERSE.md`

**المرحلة الأولى: التشغيل**
- [x] تطبيق تعديل قاعدة البيانات على الإنتاج (صاحب المحل من محرر Supabase، ٣ ديسمبر؛ تأكدنا: ٤ أعمدة في الأصناف، عمودان في الطلبات، والدالة للخادم فقط)
- [ ] إضافة
`LOYVERSE_WEBHOOK_SECRET`
في كلاودفلير
- [ ] النشر
- [ ] فحص الربط وتفعيل التحديث الفوري
- [ ] تجربة الوافل الحقيقية (الخطوة ١١)
- [ ] إبلاغ الموظفين

**المرحلة الثانية: المحاصيل**
- [ ] إعداد الخيارات في لويفرس
- [ ] 6.4 البرمجة والاختبارات
- [ ] النشر والتجربة

**سجل الجلسات**

| التاريخ | الحساب / الجلسة | ما أُنجز |
|---|---|---|
| ٢٠٢٦-١٢-٠٣ | الحساب الأول | كتابة هذه الخطة |
| ٢٠٢٦-١٢-٠٣ | الحساب الأول | برمجة المرحلة الأولى واختبارها (انظر القسم 6.5) |
