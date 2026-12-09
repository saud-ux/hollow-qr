import { Hono } from "hono";
import { z } from "zod";
import { BUSINESS_TIME_ZONE, DISPLAY_NAME_MAX_LENGTH, PASSWORD_MIN_LENGTH, RESET_CONFIRM_WORD } from "../../shared/constants";
import { formatRiyadh, normalizeEmail } from "../../shared/format";
import {
  BROADCAST_BODY_MAX,
  BROADCAST_SCHEDULE_MAX_DAYS,
  BROADCAST_TITLE_MAX,
  MAX_DISCOUNT_PERCENT,
  MAX_STOCK,
  isDiscountLive,
  type AdminOrder,
  type Discount,
  type OrderHistoryPage,
  type SalesDashboard,
} from "../../shared/ordering";
import type { Paginated, TransactionItem } from "../../shared/types";
import { ApiError } from "../http/errors";
import { repoOf, runInBackground, type HonoEnv } from "../http/context";
import { rateLimit, requireRole, requireUser } from "../http/middleware";
import { parseJsonBody, parseWith } from "../http/validation";
import { toCsv } from "../lib/csv";
import { toDashboardStats, toStaffMember, toTransactionItem } from "../loyalty/presenters";
import type { OrderHistoryParams, Repository } from "../data/repository";
import { XLSX_MIME } from "../lib/xlsx";
import { startOfDate, startOfLocalDay } from "../push/daily-summary";
import { pushOff, sendToDevices } from "../push/order-notifications";
import { salesWorkbook } from "../reports/sales-workbook";
import { checkLoyverse, LoyverseClient, LoyverseError, loyverseSettings } from "../pos/loyverse";
import { ensureStockWebhook, stockWebhookUrl, syncLoyverseStock } from "../pos/loyverse-stock";
import { toMenuItem } from "./orders";

/** A count set by hand over the till's, or null to hand the item back to the till. */
const stockOverrideSchema = z.object({ quantity: z.number().int().min(0).max(MAX_STOCK).nullable() });

const EXPORT_PAGE = 1000;
const BROADCAST_BATCH = 35;

const broadcastSchema = z.object({
  title: z.string().trim().min(1).max(BROADCAST_TITLE_MAX),
  body: z.string().trim().min(1).max(BROADCAST_BODY_MAX),
  /** Send later from the server instead of right away from the page. */
  scheduledAt: z.iso.datetime({ offset: true }).nullish(),
});
const EXPORT_MAX_PAGES = 40; // 40k rows; stays well under Workers subrequest limits

export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH)
  .max(128)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), "password must contain letters and digits");

const createStaffSchema = z.object({
  displayName: z.string().trim().min(1).max(DISPLAY_NAME_MAX_LENGTH),
  email: z.email().max(254).transform(normalizeEmail),
  password: passwordSchema,
});

const staffPasswordSchema = z.object({ password: passwordSchema });

const STAFF_ERRORS: Record<string, [404 | 409 | 400, string]> = {
  NOT_FOUND: [404, "الموظف غير موجود"],
  NOT_STAFF: [400, "هذا متاح لحسابات الموظفين فقط"],
  ALREADY_REMOVED: [409, "تم حذف هذا الموظف مسبقًا"],
  ALREADY_PAUSED: [409, "حساب الموظف موقوف مسبقًا"],
  NOT_PAUSED: [409, "حساب الموظف مفعّل"],
  WEAK_PASSWORD: [400, "كلمة المرور ضعيفة: 8 أحرف على الأقل، حروف وأرقام"],
};

function staffError(code: string): ApiError {
  const [status, message] = STAFF_ERRORS[code] ?? [400, "طلب غير صالح"];
  return new ApiError(status, status === 404 ? "NOT_FOUND" : "INVALID_REQUEST", undefined, message);
}

const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(25),
});

const discountSchema = z.object({
  percent: z.number().int().min(1).max(MAX_DISCOUNT_PERCENT),
  scope: z.enum(["all", "items"]),
  itemIds: z.array(z.uuid()).max(200).optional().default([]),
  endsAt: z.iso.datetime({ offset: true }).nullable().optional().default(null),
});

const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const resetSchema = z.object({ confirm: z.literal(RESET_CONFIRM_WORD) });
const RESET_BLOCKED = {
  OPEN_ORDERS: "فيه طلبات مفتوحة. أكملها أو ألغها قبل التصفير",
  PAID_BALANCE: "فيه عملاء شحنوا رصيد بفلوسهم، فما يمكن تصفير الأرصدة",
} as const;

/** Order history filters: state, a period of local days (both ends included) and a search. */
const historyQuery = z.object({
  status: z.enum(["all", "active", "ended", "completed", "cancelled"]).optional().default("all"),
  from: localDate.optional(),
  to: localDate.optional(),
  q: z.string().trim().max(80).optional(),
});

function historyFilter(query: z.infer<typeof historyQuery>): Omit<OrderHistoryParams, "limit" | "offset"> {
  return {
    from: query.from ? startOfDate(query.from, BUSINESS_TIME_ZONE) : null,
    to: query.to ? startOfDate(query.to, BUSINESS_TIME_ZONE, 1) : null,
    status: query.status,
    search: query.q || null,
  };
}

const HISTORY_EXPORT_PAGE = 200;
const HISTORY_EXPORT_MAX_PAGES = 50; // 10k orders

/** Every order the history filter matches, for the exports (newest first). */
async function exportedOrders(repo: Repository, filter: Omit<OrderHistoryParams, "limit" | "offset">): Promise<AdminOrder[]> {
  const orders: AdminOrder[] = [];
  for (let p = 0; p < HISTORY_EXPORT_MAX_PAGES; p++) {
    const { items } = await repo.orderHistory({ ...filter, limit: HISTORY_EXPORT_PAGE, offset: p * HISTORY_EXPORT_PAGE });
    orders.push(...items);
    if (items.length < HISTORY_EXPORT_PAGE) break;
  }
  return orders;
}

const HISTORY_STATUS_AR: Record<z.infer<typeof historyQuery>["status"], string> = {
  all: "",
  active: "الحالية",
  ended: "المنتهية",
  completed: "المسلّمة",
  cancelled: "الملغاة",
};

const riyals = (halalas: number) => (halalas / 100).toFixed(2);
const riyadh = (iso: string | null) => (iso ? formatRiyadh(iso) : "");

function orderCsvRow(o: AdminOrder): unknown[] {
  const lr = o.loyaltyResult;
  return [
    o.orderNumber,
    o.id,
    o.createdAt,
    riyadh(o.createdAt),
    o.status,
    o.fulfillment,
    o.customerName,
    o.customerPhone,
    o.memberId ?? "",
    o.items
      .map((l) => `${l.quantity}× ${l.nameAr}${l.optionNameAr ? ` (${l.optionNameAr})` : ""}${l.note ? ` [${l.note}]` : ""}`)
      .join(" | "),
    o.items.reduce((n, l) => n + l.quantity, 0),
    o.note ?? "",
    o.carDescription ?? "",
    o.deliveryAddress ?? "",
    o.deliveryLat ?? "",
    o.deliveryLng ?? "",
    riyals(o.subtotalHalalas),
    riyals(o.deliveryFeeHalalas),
    riyals(o.discountHalalas),
    o.promoPercent ?? "",
    riyals(o.promoSavingsHalalas),
    riyals(o.totalHalalas),
    o.paymentMethod,
    o.useReward ? "yes" : "no",
    lr && !lr.skipped ? lr.cupsAdded : "",
    lr?.redeem ?? "",
    riyadh(o.acceptedAt),
    riyadh(o.readyAt),
    riyadh(o.outForDeliveryAt),
    riyadh(o.customerArrivedAt),
    riyadh(o.completedAt),
    o.completedByName ?? "",
    riyadh(o.cancelledAt),
    o.cancelledBy ?? "",
    o.cancelReason ?? "",
    o.rating ?? "",
    o.ratingComment ?? "",
  ];
}

const ORDER_CSV_HEADER = [
  "order_number",
  "order_id",
  "created_at_utc",
  "created_at_riyadh",
  "status",
  "fulfillment",
  "customer_name",
  "customer_phone",
  "member_id",
  "items",
  "item_count",
  "order_note",
  "car",
  "delivery_address",
  "delivery_lat",
  "delivery_lng",
  "subtotal_sar",
  "delivery_fee_sar",
  "discount_sar",
  "promo_percent",
  "promo_savings_sar",
  "total_sar",
  "payment_method",
  "used_free_drink",
  "cups_added",
  "free_drink_result",
  "accepted_at_riyadh",
  "ready_at_riyadh",
  "out_for_delivery_at_riyadh",
  "customer_arrived_at_riyadh",
  "completed_at_riyadh",
  "completed_by",
  "cancelled_at_riyadh",
  "cancelled_by",
  "cancel_reason",
  "rating",
  "rating_comment",
];

function csvResponse(filename: string, body: string): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

function stamp(now: Date): string {
  return formatRiyadh(now.toISOString()).slice(0, 10);
}

export const adminRoutes = new Hono<HonoEnv>()
  .use("*", requireUser, requireRole("admin"), rateLimit("api", "user"))

  // Loyverse link check: store, payment type, and which menu items match by name.
  .get("/loyverse/check", async (c) => {
    c.header("Cache-Control", "no-store");
    const settings = loyverseSettings(c.env);
    if (!settings) return c.json({ enabled: false });
    const menu = await repoOf(c).listMenuItems(false);
    try {
      const check = await checkLoyverse(settings, menu);
      const byId = new Map(menu.map((m) => [m.id, m]));
      const items = check.items.map((row) => {
        const m = byId.get(row.id);
        return {
          ...row,
          // What the till says, and what the app sells from after holding open orders.
          stockFromTill: m?.stockSource === "loyverse",
          stockOverride: m?.stockSource === "override",
          tillInStock: m?.loyverseInStock ?? null,
          appStock: m?.stockQuantity ?? null,
          stockSyncedAt: m?.loyverseSyncedAt ?? null,
        };
      });
      return c.json({ enabled: true, ok: true, ...check, items, webhookSecretSet: Boolean(c.env?.LOYVERSE_WEBHOOK_SECRET?.trim()) });
    } catch (err) {
      const error = err instanceof LoyverseError ? err.message : `LOYVERSE_CHECK_FAILED: ${err instanceof Error ? err.message : "unknown"}`;
      c.get("deps").logger.error("loyverse.check_failed", { error });
      return c.json({ enabled: true, ok: false, error });
    }
  })

  // «مزامنة المخزون الآن»: read the till's balances right away.
  .post("/loyverse/stock-sync", async (c) => {
    const settings = loyverseSettings(c.env);
    if (!settings) throw new ApiError(409, "LOYVERSE_OFF");
    const result = await syncLoyverseStock({ repo: repoOf(c), logger: c.get("deps").logger, settings });
    return c.json(result);
  })

  // «تعديل يدوي»: the till's count is wrong, so the admin sets it here and the sync
  // leaves it alone. quantity null («رجّعه للكاشير») hands it back and re-reads the till.
  .post("/menu/:id/stock-override", async (c) => {
    const id = parseWith(z.uuid(), c.req.param("id"));
    const { quantity } = await parseJsonBody(c, stockOverrideSchema);
    const repo = repoOf(c);
    const { logger, config } = c.get("deps");
    const item = await repo.getMenuItem(id);
    if (!item || item.isArchived) throw new ApiError(404, "NOT_FOUND");

    if (quantity !== null) {
      const row = await repo.updateMenuItem(id, { stockSource: "override", stockQuantity: quantity });
      if (!row) throw new ApiError(404, "NOT_FOUND");
      logger.info("menu.stock_override", { itemId: id, quantity, tillInStock: item.loyverseInStock, actor: c.get("user").id });
      return c.json({ item: toMenuItem(config, row) });
    }

    if (item.stockSource !== "override") return c.json({ item: toMenuItem(config, item) });
    // Back to uncounted; the sync below links it to the till again if the till tracks it.
    await repo.updateMenuItem(id, { stockSource: "manual", stockQuantity: null });
    const settings = loyverseSettings(c.env);
    const sync = settings ? await syncLoyverseStock({ repo, logger, settings }) : null;
    const row = await repo.getMenuItem(id);
    if (!row) throw new ApiError(404, "NOT_FOUND");
    logger.info("menu.stock_override_off", { itemId: id, actor: c.get("user").id, synced: sync?.ok ?? null });
    return c.json({ item: toMenuItem(config, row), syncError: sync && !sync.ok ? sync.error : undefined });
  })

  // «تفعيل التحديث الفوري»: registers the inventory webhook in Loyverse (once).
  .post("/loyverse/webhook", async (c) => {
    const settings = loyverseSettings(c.env);
    if (!settings) throw new ApiError(409, "LOYVERSE_OFF");
    const secret = c.env?.LOYVERSE_WEBHOOK_SECRET?.trim();
    if (!secret) return c.json({ ok: false, error: "LOYVERSE_WEBHOOK_SECRET_MISSING" });
    const { appUrl } = c.get("deps").config;
    if (!appUrl.startsWith("https://")) return c.json({ ok: false, error: "LOYVERSE_WEBHOOK_NEEDS_HTTPS" });
    try {
      const { status } = await ensureStockWebhook(new LoyverseClient(settings.token), stockWebhookUrl(appUrl, secret));
      c.get("deps").logger.info("loyverse.webhook", { status });
      return c.json({ ok: true, status });
    } catch (err) {
      const error = err instanceof LoyverseError ? err.message : `LOYVERSE_WEBHOOK_FAILED: ${err instanceof Error ? err.message : "unknown"}`;
      c.get("deps").logger.error("loyverse.webhook_failed", { error });
      return c.json({ ok: false, error });
    }
  })

  .get("/stats", async (c) => {
    const stats = await repoOf(c).getDashboardStats(BUSINESS_TIME_ZONE);
    return c.json(toDashboardStats(stats));
  })

  .get("/customers/:id/transactions", async (c) => {
    const id = parseWith(z.uuid(), c.req.param("id"));
    const { page, pageSize } = parseWith(pageQuery, c.req.query());
    const { rows, total } = await repoOf(c).listTransactions(id, pageSize, (page - 1) * pageSize);
    const body: Paginated<TransactionItem> = { items: rows.map(toTransactionItem), total, page, pageSize };
    return c.json(body);
  })

  .get("/staff", async (c) => {
    const staff = await repoOf(c).listStaff();
    return c.json({ items: staff.map(toStaffMember) });
  })

  .post("/staff", async (c) => {
    const body = await parseJsonBody(c, createStaffSchema);
    const result = await repoOf(c).createStaffUser(body);
    if (!result.ok) {
      throw new ApiError(result.code === "EMAIL_EXISTS" ? 409 : 400, result.code === "EMAIL_EXISTS" ? "EMAIL_EXISTS" : "INVALID_REQUEST");
    }
    c.get("deps").logger.info("admin.staff_created", { actor: c.get("user").id, staffUserId: result.userId });
    return c.json({ id: result.userId }, 201);
  })

  .post("/staff/:id/remove", async (c) => {
    const id = parseWith(z.uuid(), c.req.param("id"));
    const result = await repoOf(c).removeStaffUser(id);
    if (!result.ok) {
      if (result.code === "NOT_FOUND") throw new ApiError(404, "NOT_FOUND");
      if (result.code === "ALREADY_REMOVED") throw new ApiError(409, "INVALID_REQUEST", undefined, "تم حذف هذا الموظف مسبقًا");
      throw new ApiError(400, "INVALID_REQUEST", undefined, "يمكن حذف حسابات الموظفين فقط");
    }
    c.get("deps").logger.info("admin.staff_removed", { actor: c.get("user").id, staffUserId: id });
    return c.json({ ok: true });
  })

  // Pause / resume: a paused account can't sign in, stays on the list and keeps its history.
  .post("/staff/:id/pause", async (c) => {
    const id = parseWith(z.uuid(), c.req.param("id"));
    const result = await repoOf(c).setStaffPaused(id, true);
    if (!result.ok) throw staffError(result.code);
    c.get("deps").logger.info("admin.staff_paused", { actor: c.get("user").id, staffUserId: id });
    return c.json({ ok: true });
  })

  .post("/staff/:id/resume", async (c) => {
    const id = parseWith(z.uuid(), c.req.param("id"));
    const result = await repoOf(c).setStaffPaused(id, false);
    if (!result.ok) throw staffError(result.code);
    c.get("deps").logger.info("admin.staff_resumed", { actor: c.get("user").id, staffUserId: id });
    return c.json({ ok: true });
  })

  .post("/staff/:id/password", async (c) => {
    const id = parseWith(z.uuid(), c.req.param("id"));
    const { password } = await parseJsonBody(c, staffPasswordSchema);
    const result = await repoOf(c).setStaffPassword(id, password);
    if (!result.ok) throw staffError(result.code);
    c.get("deps").logger.info("admin.staff_password_set", { actor: c.get("user").id, staffUserId: id });
    return c.json({ ok: true });
  })

  .post("/reset", async (c) => {
    await parseJsonBody(c, resetSchema);
    const { logger, wallet } = c.get("deps");
    const actor = c.get("user").id;
    const result = await repoOf(c).resetShopData(actor);
    if (!result.ok) {
      if (result.code === "FORBIDDEN") throw new ApiError(403, "FORBIDDEN");
      throw new ApiError(409, "INVALID_REQUEST", undefined, RESET_BLOCKED[result.code]);
    }
    logger.info("admin.data_reset", { actor, orders: result.orders, cards: result.passSerials.length });
    // Cards in Wallet show zero cups again, one at a time to stay under the request limits.
    if (wallet && result.passSerials.length > 0) {
      runInBackground(c, (async () => {
        for (const serial of result.passSerials) await wallet.passChanged(serial);
      })());
    }
    return c.json({ orders: result.orders, cards: result.passSerials.length });
  })

  .get("/export/customers.csv", async (c) => {
    const repo = repoOf(c);
    const rows: unknown[][] = [];
    for (let page = 0; page < EXPORT_MAX_PAGES; page++) {
      const { rows: batch } = await repo.searchCustomers("", EXPORT_PAGE, page * EXPORT_PAGE, true);
      for (const r of batch) {
        rows.push([
          r.memberId,
          r.displayName,
          r.email,
          r.stampCount,
          r.rewardAvailable ? "yes" : "no",
          r.membershipStatus,
          r.createdAt,
          formatRiyadh(r.createdAt),
          r.lastMutationAt ?? "",
          formatRiyadh(r.lastMutationAt),
        ]);
      }
      if (batch.length < EXPORT_PAGE) break;
    }
    const csv = toCsv(
      [
        "member_id",
        "name",
        "email",
        "stamp_count",
        "reward_available",
        "membership_status",
        "created_at_utc",
        "created_at_riyadh",
        "last_activity_utc",
        "last_activity_riyadh",
      ],
      rows,
    );
    return csvResponse(`hollow-customers-${stamp(c.get("deps").now())}.csv`, csv);
  })

  .get("/export/transactions.csv", async (c) => {
    const repo = repoOf(c);
    const rows: unknown[][] = [];
    for (let page = 0; page < EXPORT_MAX_PAGES; page++) {
      const { rows: batch } = await repo.listTransactions(null, EXPORT_PAGE, page * EXPORT_PAGE);
      for (const t of batch) {
        rows.push([
          t.id,
          t.createdAt,
          formatRiyadh(t.createdAt),
          t.memberId,
          t.customerName,
          t.action,
          t.quantity,
          t.delta,
          t.previousStampCount,
          t.newStampCount,
          t.previousRewardAvailable ? "yes" : "no",
          t.newRewardAvailable ? "yes" : "no",
          t.previousMembershipStatus,
          t.newMembershipStatus,
          t.actorName,
          t.actorRole,
          t.reversalOf ?? "",
          t.reversedBy ?? "",
        ]);
      }
      if (batch.length < EXPORT_PAGE) break;
    }
    const csv = toCsv(
      [
        "transaction_id",
        "created_at_utc",
        "created_at_riyadh",
        "member_id",
        "customer_name",
        "action",
        "quantity",
        "delta",
        "previous_stamp_count",
        "new_stamp_count",
        "previous_reward_available",
        "new_reward_available",
        "previous_membership_status",
        "new_membership_status",
        "actor_name",
        "actor_role",
        "reversal_of",
        "reversed_by",
      ],
      rows,
    );
    return csvResponse(`hollow-transactions-${stamp(c.get("deps").now())}.csv`, csv);
  })

  // Discount: one percentage off the whole menu or chosen items.
  .get("/discount", async (c) => {
    const discount = await repoOf(c).getDiscount();
    c.header("Cache-Control", "no-store");
    return c.json({ discount, live: isDiscountLive(discount, c.get("deps").now().getTime()) });
  })

  .put("/discount", async (c) => {
    const body = await parseJsonBody(c, discountSchema);
    const { now, logger } = c.get("deps");
    const repo = repoOf(c);
    if (body.endsAt && new Date(body.endsAt).getTime() <= now().getTime()) {
      throw new ApiError(400, "INVALID_REQUEST", undefined, "وقت انتهاء الخصم لازم يكون بعد الحين");
    }
    let itemIds: string[] = [];
    if (body.scope === "items") {
      const onMenu = new Set((await repo.listMenuItems(false)).map((i) => i.id));
      itemIds = [...new Set(body.itemIds)].filter((id) => onMenu.has(id));
      if (itemIds.length === 0) throw new ApiError(400, "INVALID_REQUEST", undefined, "اختر صنفًا واحدًا على الأقل");
    }
    const saved: Discount | null = await repo.setDiscount({
      percent: body.percent,
      scope: body.scope,
      itemIds,
      endsAt: body.endsAt ? new Date(body.endsAt).toISOString() : null,
    });
    logger.info("discount.saved", { percent: body.percent, scope: body.scope, items: itemIds.length, endsAt: body.endsAt, actor: c.get("user").id });
    return c.json({ discount: saved, live: isDiscountLive(saved, now().getTime()) });
  })

  .delete("/discount", async (c) => {
    await repoOf(c).setDiscount(null);
    c.get("deps").logger.info("discount.stopped", { actor: c.get("user").id });
    return c.json({ discount: null, live: false });
  })

  // Order history: every order, open or finished, with all its details.
  .get("/orders", async (c) => {
    const query = parseWith(historyQuery, c.req.query());
    const { page, pageSize } = parseWith(pageQuery, c.req.query());
    const result = await repoOf(c).orderHistory({ ...historyFilter(query), limit: pageSize, offset: (page - 1) * pageSize });
    const body: OrderHistoryPage = { ...result, page, pageSize };
    c.header("Cache-Control", "no-store");
    return c.json(body);
  })

  .get("/export/orders.csv", async (c) => {
    const filter = historyFilter(parseWith(historyQuery, c.req.query()));
    const rows = (await exportedOrders(repoOf(c), filter)).map(orderCsvRow);
    return csvResponse(`hollow-orders-${stamp(c.get("deps").now())}.csv`, toCsv(ORDER_CSV_HEADER, rows));
  })

  // The sales workbook (Excel): summary, days, items, busy hours, orders and lines, for the same filters.
  .get("/export/sales.xlsx", async (c) => {
    const query = parseWith(historyQuery, c.req.query());
    const now = c.get("deps").now();
    const orders = await exportedOrders(repoOf(c), historyFilter(query));
    const filters = [HISTORY_STATUS_AR[query.status] && `الحالة: ${HISTORY_STATUS_AR[query.status]}`, query.q && `بحث: ${query.q}`].filter(Boolean).join(" · ");
    const bytes = salesWorkbook({ orders, from: query.from ?? null, to: query.to ?? null, filters, now });
    const period = query.from && query.to ? (query.from === query.to ? query.from : `${query.from}_${query.to}`) : stamp(now);
    return new Response(bytes.slice().buffer, {
      status: 200,
      headers: {
        "Content-Type": XLSX_MIME,
        "Content-Disposition": `attachment; filename="hollow-sales-${period}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  })

  // Sales dashboard. "today" compares with yesterday up to the same time;
  // 7d / 30d compare with the 7 / 30 days before.
  .get("/sales", async (c) => {
    const range = parseWith(z.enum(["today", "7d", "30d"]).default("7d"), c.req.query("range"));
    const now = c.get("deps").now();
    const days = range === "today" ? 1 : range === "7d" ? 7 : 30;
    const from = startOfLocalDay(now, BUSINESS_TIME_ZONE, days - 1);
    const span = days * 24 * 60 * 60 * 1000;
    const prevFrom = new Date(from.getTime() - span);
    const prevTo = new Date(now.getTime() - span);
    c.header("Cache-Control", "no-store");
    const repo = repoOf(c);
    const [report, service] = await Promise.all([
      repo.salesReport(range, from, now, prevFrom, prevTo, BUSINESS_TIME_ZONE),
      repo.serviceReport(from, now, prevFrom, prevTo),
    ]);
    const body: SalesDashboard = { ...report, service };
    return c.json(body);
  })

  .get("/ratings", async (c) => {
    return c.json(await repoOf(c).ratingOverview(30));
  })

  // Offers: the admin writes a message, then the page sends it in batches
  // (one request per batch keeps each Worker call under the subrequest limit).
  .get("/broadcasts", async (c) => {
    const repo = repoOf(c);
    const [items, recipients] = await Promise.all([repo.listBroadcasts(8), repo.offerPushCount()]);
    return c.json({ items, recipients });
  })

  .post("/broadcasts", async (c) => {
    const { title, body, scheduledAt: when } = await parseJsonBody(c, broadcastSchema);
    const repo = repoOf(c);
    let scheduledAt: Date | null = null;
    if (when) {
      scheduledAt = new Date(when);
      const now = c.get("deps").now().getTime();
      // A minute of slack for the clock on the admin's phone.
      if (scheduledAt.getTime() < now - 60_000 || scheduledAt.getTime() > now + BROADCAST_SCHEDULE_MAX_DAYS * 86_400_000) {
        throw new ApiError(400, "INVALID_REQUEST", undefined, `اختر وقتًا من الآن إلى ${BROADCAST_SCHEDULE_MAX_DAYS} يوم`);
      }
    }
    // No wait between offers: the dashboard asks before each one is sent.
    const recipients = await repo.offerPushCount();
    if (recipients === 0 && !scheduledAt) throw new ApiError(409, "NO_RECIPIENTS");
    const broadcast = await repo.createBroadcast({ title, body, sentBy: c.get("user").id, recipients, scheduledAt });
    c.get("deps").logger.info("broadcast.created", { id: broadcast.id, recipients, scheduled: scheduledAt !== null });
    return c.json({ broadcast }, 201);
  })

  // A scheduled offer can be called off until the server starts sending it.
  .post("/broadcasts/:id/cancel", async (c) => {
    const id = parseWith(z.uuid(), c.req.param("id"));
    const result = await repoOf(c).cancelBroadcast(id, c.get("deps").now());
    if (result === "NOT_FOUND") throw new ApiError(404, "NOT_FOUND");
    if (result === "ALREADY_SENT") throw new ApiError(409, "ALREADY_SENT");
    c.get("deps").logger.info("broadcast.cancelled", { id });
    return c.json({ ok: true });
  })

  .post("/broadcasts/:id/send", async (c) => {
    const id = parseWith(z.uuid(), c.req.param("id"));
    const { after } = await parseJsonBody(c, z.object({ after: z.string().regex(/^[0-9a-f]{64,200}$/).nullable() }));
    const deps = c.get("deps");
    const repo = repoOf(c);
    const broadcast = await repo.getBroadcast(id);
    if (!broadcast) throw new ApiError(404, "NOT_FOUND");
    // Scheduled offers are sent by the server; the page must not send them too.
    if (broadcast.scheduledAt) throw new ApiError(409, "ALREADY_SENT");
    const push = { repo, appPush: deps.appPush, webPush: deps.webPush, logger: deps.logger };
    if (pushOff(push)) throw new ApiError(503, "CONFIG_ERROR");
    const devices = await repo.offerPushDevices(after, BROADCAST_BATCH);
    const delivered = await sendToDevices(push, devices, {
      title: broadcast.title,
      body: broadcast.body,
      collapseId: `offer-${broadcast.id}`,
      data: { link: "menu" },
    });
    const sent = broadcast.sent + delivered;
    await repo.setBroadcastSent(id, sent);
    const next = devices.length === BROADCAST_BATCH ? devices[devices.length - 1]!.token : null;
    if (!next) deps.logger.info("broadcast.sent", { id, sent, recipients: broadcast.recipients });
    return c.json({ sent, next });
  });
