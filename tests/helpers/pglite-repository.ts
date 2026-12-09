/**
 * Repository backed by PGlite running the real migrations. Mirrors
 * SupabaseRepository query-for-query so API tests exercise the real SQL.
 */
import type { PGlite } from "@electric-sql/pglite";
import {
  mapAccount,
  mapBroadcast,
  mapMenuItem,
  mapNotificationPrefs,
  mapOrder,
  mapOrderSummary,
  mapRatingOverview,
  DISCOUNT_COLUMNS,
  mapDiscount,
  loyverseLevelsJson,
  mapOrderHistory,
  mapSalesReport,
  mapScheduledBroadcast,
  mapServiceReport,
  notificationPrefsColumns,
  rateOrderResult,
  mapProfile,
  mapPushDevice,
  mapSearchRow,
  mapShopSettings,
  mapTransaction,
  menuItemColumns,
  shopSettingsColumns,
  totalFrom,
} from "../../src/server/data/mappers";
import { isDiscountLive, type Discount, type NotificationPrefs, type OrderStatus, type SalesRange, type ShopSettings, type StockSource } from "../../src/shared/ordering";
import type { SavedPlace } from "../../src/shared/types";
import type { CarDetails, SavedCar } from "../../src/shared/cars";
import type {
  ApplyActionParams,
  ApplyActionResult,
  CancelBroadcastResult,
  CreateStaffParams,
  CreateStaffResult,
  DashboardStatsRow,
  DeleteAccountResult,
  ListOrdersParams,
  LoyverseStockLevel,
  OrderHistoryParams,
  MenuItemInput,
  OrderRpcResult,
  PauseStaffResult,
  PlaceInput,
  PlaceOrderParams,
  RemoveStaffResult,
  ResetShopResult,
  PushLang,
  Repository,
  SetStaffPasswordResult,
  StaffAlertKind,
  WebPushKeyPair,
} from "../../src/server/data/repository";
import { deleteAccountCode, saveCarResult, savePlaceResult, staffPauseBlock } from "../../src/server/data/repository";

type Raw = Record<string, unknown>;

const ACCOUNT_SQL = `select a.*, p.display_name, p.email from public.loyalty_accounts a join public.profiles p on p.id = a.user_id`;

/** Builds "col = $n" assignments from a whitelisted column map. */
function assignments(cols: Raw, jsonCols: string[] = []): { sql: string; values: unknown[] } {
  const keys = Object.keys(cols);
  return {
    sql: keys.map((k, i) => `${k} = $${i + 1}${jsonCols.includes(k) ? "::jsonb" : ""}`).join(", "),
    values: keys.map((k) => (jsonCols.includes(k) ? JSON.stringify(cols[k]) : cols[k])),
  };
}

/** Past orders point at the row: restrict_violation (on delete restrict) or foreign_key_violation. */
const FOREIGN_KEY_BLOCKS = new Set(["23001", "23503"]);

export class PgliteRepository implements Repository {
  /** Stand-in for the Storage bucket: path -> content type. */
  readonly images = new Map<string, string>();

  constructor(private readonly db: PGlite) {}
  async benefits(action: string, actorId: string, payload: Record<string, unknown>): Promise<unknown> {
    const r = await this.db.query<{ r: unknown }>("select public.benefits($1, $2::uuid, $3::jsonb) as r", [action, actorId, JSON.stringify(payload)]);
    return r.rows[0]!.r;
  }


  private async one(sql: string, params: unknown[]): Promise<Raw | undefined> {
    const res = await this.db.query<Raw>(sql, params);
    return res.rows[0];
  }

  async getProfile(userId: string) {
    const r = await this.one("select * from public.profiles where id = $1", [userId]);
    return r ? mapProfile(r) : null;
  }
  async ensureLoyaltyAccount(userId: string) {
    await this.db.query("select public.ensure_loyalty_account($1)", [userId]);
  }
  private async accountWhere(column: string, value: string) {
    const r = await this.one(`${ACCOUNT_SQL} where a.${column} = $1`, [value]);
    return r ? mapAccount(r) : null;
  }
  getAccountByUserId(id: string) {
    return this.accountWhere("user_id", id);
  }
  getAccountById(id: string) {
    return this.accountWhere("id", id);
  }
  getAccountByMemberId(id: string) {
    return this.accountWhere("member_id", id);
  }
  getAccountByQrTokenId(id: string) {
    return this.accountWhere("qr_token_id", id);
  }
  getAccountBySerial(id: string) {
    return this.accountWhere("pass_serial", id);
  }

  async applyLoyaltyAction(p: ApplyActionParams): Promise<ApplyActionResult> {
    const r = await this.one(
      "select public.apply_loyalty_action($1::uuid, $2::uuid, $3::public.loyalty_action, $4::int, $5::int, $6::uuid, $7::boolean, $8::int, $9::text) as r",
      [
        p.actorId,
        p.accountId,
        p.action,
        p.quantity ?? null,
        p.targetStampCount ?? null,
        p.idempotencyKey ?? null,
        p.confirmRecent ?? false,
        p.recentWindowSeconds,
        p.source ?? "dashboard",
      ],
    );
    return r!.r as ApplyActionResult;
  }

  async searchCustomers(query: string, limit: number, offset: number, includeEmail: boolean) {
    const res = await this.db.query<Raw>("select * from public.search_customers($1, $2, $3, $4)", [query, limit, offset, includeEmail]);
    return { rows: res.rows.map(mapSearchRow), total: totalFrom(res.rows) };
  }
  async listTransactions(accountId: string | null, limit: number, offset: number) {
    const res = await this.db.query<Raw>("select * from public.list_loyalty_transactions($1, $2, $3)", [accountId, limit, offset]);
    return { rows: res.rows.map(mapTransaction), total: totalFrom(res.rows) };
  }
  async getDashboardStats(tz: string) {
    const r = await this.one("select public.admin_dashboard_stats($1) as s", [tz]);
    return r!.s as DashboardStatsRow;
  }
  async listStaff() {
    const res = await this.db.query<Raw>("select * from public.profiles where role in ('staff','admin') and (disabled_at is null or staff_paused) order by created_at");
    return res.rows.map(mapProfile);
  }
  async createStaffUser(p: CreateStaffParams): Promise<CreateStaffResult> {
    const exists = await this.one("select 1 from auth.users where lower(email) = lower($1)", [p.email]);
    if (exists) return { ok: false, code: "EMAIL_EXISTS" };
    const r = await this.one(
      `insert into auth.users (email, raw_user_meta_data, raw_app_meta_data, email_confirmed_at)
       values ($1, jsonb_build_object('display_name', $2::text), '{"hollow_role":"staff"}', now()) returning id`,
      [p.email, p.displayName],
    );
    return { ok: true, userId: String(r!.id) };
  }
  async removeStaffUser(userId: string): Promise<RemoveStaffResult> {
    const profile = await this.getProfile(userId);
    if (!profile) return { ok: false, code: "NOT_FOUND" };
    if (profile.role !== "staff") return { ok: false, code: "NOT_STAFF" };
    if (profile.disabledAt !== null && !profile.staffPaused) return { ok: false, code: "ALREADY_REMOVED" };
    if (profile.staffPaused) await this.db.query("update public.profiles set staff_paused = false where id = $1 and role = 'staff' and staff_paused", [userId]);
    else await this.db.query("update public.profiles set disabled_at = now() where id = $1 and role = 'staff' and disabled_at is null", [userId]);
    return { ok: true };
  }
  /** Passwords that would be set (Supabase Auth does it in production). */
  readonly staffPasswords = new Map<string, string>();
  async setStaffPaused(userId: string, paused: boolean): Promise<PauseStaffResult> {
    const blocked = staffPauseBlock(await this.getProfile(userId), paused);
    if (blocked) return { ok: false, code: blocked };
    if (paused) await this.db.query("update public.profiles set disabled_at = now(), staff_paused = true where id = $1 and role = 'staff' and disabled_at is null", [userId]);
    else await this.db.query("update public.profiles set disabled_at = null, staff_paused = false where id = $1 and role = 'staff' and staff_paused", [userId]);
    return { ok: true };
  }
  async setStaffPassword(userId: string, password: string): Promise<SetStaffPasswordResult> {
    const profile = await this.getProfile(userId);
    if (!profile) return { ok: false, code: "NOT_FOUND" };
    if (profile.role !== "staff") return { ok: false, code: "NOT_STAFF" };
    if (profile.disabledAt !== null && !profile.staffPaused) return { ok: false, code: "ALREADY_REMOVED" };
    this.staffPasswords.set(userId, password);
    return { ok: true };
  }
  async resetShopData(actorId: string): Promise<ResetShopResult> {
    return (await this.one("select public.reset_shop_data($1) as result", [actorId]))!.result as ResetShopResult;
  }

  async listMenuItems(includeArchived: boolean) {
    const res = await this.db.query<Raw>(
      `select * from public.menu_items where deleted_at is null and ($1 or not is_archived) order by category, sort_order, name_ar`,
      [includeArchived],
    );
    return res.rows.map(mapMenuItem);
  }
  async getMenuItem(id: string) {
    const r = await this.one("select * from public.menu_items where id = $1", [id]);
    return r ? mapMenuItem(r) : null;
  }
  async createMenuItem(input: MenuItemInput) {
    const cols = menuItemColumns(input);
    const keys = Object.keys(cols);
    const r = await this.one(
      `insert into public.menu_items (${keys.join(", ")}) values (${keys.map((k, i) => `$${i + 1}${k === "options" ? "::jsonb" : ""}`).join(", ")}) returning *`,
      keys.map((k) => (k === "options" ? JSON.stringify(cols[k]) : cols[k])),
    );
    return mapMenuItem(r!);
  }
  async updateMenuItem(id: string, patch: Partial<MenuItemInput> & { imagePath?: string | null; stockQuantity?: number | null; stockSource?: StockSource }) {
    const { sql, values } = assignments(menuItemColumns(patch), ["options"]);
    if (!sql) return this.getMenuItem(id);
    const r = await this.one(`update public.menu_items set ${sql} where id = $${values.length + 1} returning *`, [...values, id]);
    return r ? mapMenuItem(r) : null;
  }
  async deleteMenuItem(id: string) {
    try {
      return (await this.one("delete from public.menu_items where id = $1 returning id", [id])) ? ("deleted" as const) : null;
    } catch (err) {
      if (!FOREIGN_KEY_BLOCKS.has((err as { code?: string }).code ?? "")) throw err;
      const kept = await this.one("update public.menu_items set deleted_at = now(), is_archived = true where id = $1 returning id", [id]);
      return kept ? ("kept" as const) : null;
    }
  }
  uploadMenuImage(path: string, _bytes: Uint8Array, contentType: string) {
    this.images.set(path, contentType);
    return Promise.resolve();
  }
  deleteMenuImage(path: string) {
    this.images.delete(path);
    return Promise.resolve();
  }
  async getShopSettings() {
    return mapShopSettings((await this.one("select * from public.shop_settings where id = 1", []))!);
  }
  async updateShopSettings(patch: Partial<ShopSettings>) {
    const { sql, values } = assignments(shopSettingsColumns(patch), ["weekly_hours"]);
    if (sql) await this.db.query(`update public.shop_settings set ${sql} where id = 1`, values);
    return this.getShopSettings();
  }
  async getDiscount() {
    return mapDiscount((await this.one(`select ${DISCOUNT_COLUMNS} from public.shop_settings where id = 1`, []))!);
  }
  async setDiscount(d: Omit<Discount, "startedAt"> | null) {
    const current = await this.getDiscount();
    const startedAt = d && isDiscountLive(current, Date.now()) ? current.startedAt : new Date().toISOString();
    if (d) {
      await this.db.query(
        "update public.shop_settings set discount_percent = $1, discount_scope = $2, discount_item_ids = $3::uuid[], discount_ends_at = $4, discount_started_at = $5 where id = 1",
        [d.percent, d.scope, d.scope === "items" ? d.itemIds : [], d.endsAt, startedAt],
      );
    } else {
      await this.db.query("update public.shop_settings set discount_percent = null, discount_item_ids = '{}', discount_ends_at = null, discount_started_at = null where id = 1");
    }
    return this.getDiscount();
  }
  async isShopOpen(timeZone: string) {
    const r = await this.one("select public.shop_is_open(now(), $1) as open", [timeZone]);
    return Boolean(r!.open);
  }
  async placeOrder(p: PlaceOrderParams): Promise<OrderRpcResult> {
    if (p.couponCode || p.giftCups || p.useBalance) return await this.benefits("place", p.customerId, p as unknown as Record<string, unknown>) as OrderRpcResult;
    const r = await this.one(
      "select public.place_order($1, $2::jsonb, $3::public.fulfillment_type, $4, $5, $6, $7, $8, $9, $10, $11, $12) as r",
      [
        p.customerId,
        JSON.stringify(p.items.map((i) => ({ menu_item_id: i.menuItemId, quantity: i.quantity, note: i.note, option_id: i.optionId }))),
        p.fulfillment,
        p.phone,
        p.carDescription,
        p.deliveryAddress,
        p.deliveryLat,
        p.deliveryLng,
        p.note,
        p.useReward,
        p.idempotencyKey,
        p.timeZone,
      ],
    );
    return r!.r as OrderRpcResult;
  }
  async applyLoyverseStock(levels: LoyverseStockLevel[], holdMinutes = 15) {
    const r = await this.one("select public.apply_loyverse_stock($1::jsonb, $2) as r", [JSON.stringify(loyverseLevelsJson(levels)), holdMinutes]);
    const out = r!.r as Raw;
    return { updated: Number(out.updated ?? 0), released: Number(out.released ?? 0) };
  }
  async markOrderSentToLoyverse(orderId: string, receiptNumber: string) {
    await this.db.query("update public.orders set loyverse_receipt_number = $2, loyverse_sent_at = now() where id = $1", [orderId, receiptNumber.slice(0, 64)]);
  }
  async setOrderStatus(actorId: string, orderId: string, status: OrderStatus, cancelReason: string | null) {
    const r = await this.one("select public.set_order_status($1, $2, $3::public.order_status, $4) as r", [actorId, orderId, status, cancelReason]);
    return r!.r as OrderRpcResult;
  }
  async customerOrderAction(customerId: string, orderId: string, action: "cancel" | "arrived") {
    const r = await this.one("select public.customer_order_action($1, $2, $3) as r", [customerId, orderId, action]);
    return r!.r as OrderRpcResult;
  }
  async listOrders(p: ListOrdersParams) {
    const r = await this.one("select public.list_orders($1, $2, $3, $4, $5) as r", [
      p.customerId ?? null,
      p.orderId ?? null,
      p.scope,
      p.recentMinutes ?? 120,
      p.limit ?? 50,
    ]);
    return (r!.r as Raw[]).map(mapOrder);
  }

  async orderHistory(p: OrderHistoryParams) {
    const r = await this.one("select public.order_history($1, $2, $3, $4, $5, $6) as r", [
      p.from?.toISOString() ?? null,
      p.to?.toISOString() ?? null,
      p.status,
      p.search,
      p.limit,
      p.offset,
    ]);
    return mapOrderHistory(r!.r as Raw);
  }

  async walletRegisterDevice(device: string, pushToken: string, passType: string, serial: string) {
    const r = await this.one("select public.wallet_register_device($1, $2, $3, $4) as r", [device, pushToken, passType, serial]);
    return r!.r as "created" | "exists" | "unknown_pass";
  }
  async walletUnregisterDevice(device: string, passType: string, serial: string) {
    await this.db.query("select public.wallet_unregister_device($1, $2, $3)", [device, passType, serial]);
  }
  async walletUpdatedSerials(device: string, passType: string, since: bigint | null) {
    const res = await this.db.query<Raw>("select * from public.wallet_updated_serials($1, $2, $3)", [
      device,
      passType,
      since === null ? null : since.toString(),
    ]);
    return res.rows.map((r) => ({ serial: String(r.pass_serial), tag: BigInt(String(r.update_tag)) }));
  }
  async registerPushDevice(userId: string, token: string, lang: PushLang) {
    await this.db.query(
      `insert into public.push_devices (token, user_id, lang) values ($1, $2, $3)
       on conflict (token) do update set user_id = excluded.user_id, lang = excluded.lang`,
      [token, userId, lang],
    );
  }
  async registerWebPushDevice(userId: string, token: string, sub: { endpoint: string; p256dh: string; auth: string }, lang: PushLang) {
    await this.db.query(
      `insert into public.push_devices (token, user_id, platform, lang, web_endpoint, web_p256dh, web_auth) values ($1, $2, 'web', $3, $4, $5, $6)
       on conflict (token) do update set user_id = excluded.user_id, lang = excluded.lang,
         web_endpoint = excluded.web_endpoint, web_p256dh = excluded.web_p256dh, web_auth = excluded.web_auth`,
      [token, userId, lang, sub.endpoint, sub.p256dh, sub.auth],
    );
  }
  async unregisterPushDevice(userId: string, token: string) {
    await this.db.query("delete from public.push_devices where token = $1 and user_id = $2", [token, userId]);
  }
  async pushDevicesForOrder(orderId: string) {
    const res = await this.db.query<Raw>(
      `select d.* from public.push_devices d join public.orders o on o.customer_id = d.user_id where o.id = $1 limit 20`,
      [orderId],
    );
    return res.rows.map(mapPushDevice);
  }
  async getWebPushKeys(): Promise<WebPushKeyPair | null> {
    const r = await this.one("select public_key, private_jwk from public.web_push_keys where id = 1", []);
    return r ? { publicKey: String(r.public_key), privateJwk: r.private_jwk as JsonWebKey } : null;
  }
  async saveWebPushKeys(keys: WebPushKeyPair): Promise<WebPushKeyPair> {
    await this.db.query("insert into public.web_push_keys (id, public_key, private_jwk) values (1, $1, $2::jsonb) on conflict (id) do nothing", [
      keys.publicKey,
      JSON.stringify(keys.privateJwk),
    ]);
    return (await this.getWebPushKeys())!;
  }
  async deletePushToken(token: string) {
    await this.db.query("delete from public.push_devices where token = $1", [token]);
  }
  async saveLiveActivity(orderId: string, token: string, lang: PushLang) {
    await this.db.query(
      `insert into public.live_activities (push_token, order_id, lang) values ($1, $2, $3)
       on conflict (push_token) do update set order_id = excluded.order_id, lang = excluded.lang`,
      [token, orderId, lang],
    );
  }
  async liveActivitiesForOrder(orderId: string): Promise<{ token: string; lang: PushLang }[]> {
    const res = await this.db.query<Raw>("select push_token, lang from public.live_activities where order_id = $1 limit 10", [orderId]);
    return res.rows.map((r) => ({ token: String(r.push_token), lang: r.lang === "en" ? "en" : "ar" }));
  }
  async deleteLiveActivities(orderId: string, token?: string) {
    if (token) await this.db.query("delete from public.live_activities where order_id = $1 and push_token = $2", [orderId, token]);
    else await this.db.query("delete from public.live_activities where order_id = $1", [orderId]);
  }
  async staffPushDevices(kind: StaffAlertKind) {
    const res = await this.db.query<Raw>("select * from public.staff_push_devices($1)", [kind]);
    return res.rows.map(mapPushDevice);
  }
  async offerPushDevices(after: string | null, limit: number) {
    const res = await this.db.query<Raw>("select * from public.offer_push_devices($1, $2)", [after, limit]);
    return res.rows.map(mapPushDevice);
  }
  async offerPushCount() {
    return Number((await this.one("select public.offer_push_count() as n", []))!.n);
  }
  async getNotificationPrefs(userId: string) {
    return mapNotificationPrefs(await this.one("select * from public.notification_prefs where user_id = $1", [userId]));
  }
  async setNotificationPrefs(userId: string, patch: Partial<NotificationPrefs>) {
    const cols = notificationPrefsColumns({ ...(await this.getNotificationPrefs(userId)), ...patch });
    const r = await this.one(
      `insert into public.notification_prefs (user_id, offers, new_orders, daily_summary, low_ratings) values ($1, $2, $3, $4, $5)
       on conflict (user_id) do update set offers = excluded.offers, new_orders = excluded.new_orders,
         daily_summary = excluded.daily_summary, low_ratings = excluded.low_ratings
       returning *`,
      [userId, cols.offers, cols.new_orders, cols.daily_summary, cols.low_ratings],
    );
    return mapNotificationPrefs(r);
  }
  async createBroadcast(input: { title: string; body: string; sentBy: string; recipients: number; scheduledAt?: Date | null }) {
    const r = await this.one(
      "insert into public.push_broadcasts (title, body, sent_by, recipients, scheduled_at) values ($1, $2, $3, $4, $5) returning *",
      [input.title, input.body, input.sentBy, input.recipients, input.scheduledAt ? input.scheduledAt.toISOString() : null],
    );
    return mapBroadcast(r!);
  }
  async claimDueBroadcast(now: Date) {
    const r = await this.one("select * from public.claim_due_broadcast($1, 50)", [now.toISOString()]);
    return r && r.id ? mapScheduledBroadcast(r) : null;
  }
  async advanceBroadcast(id: string, sent: number, cursor: string | null, finished: boolean, now: Date) {
    await this.db.query("select public.advance_broadcast($1, $2, $3, $4, $5)", [id, sent, cursor, finished, now.toISOString()]);
  }
  async cancelBroadcast(id: string, now: Date) {
    return (await this.one("select public.cancel_broadcast($1, $2) as r", [id, now.toISOString()]))!.r as CancelBroadcastResult;
  }
  async getBroadcast(id: string) {
    const r = await this.one("select * from public.push_broadcasts where id = $1", [id]);
    return r ? mapBroadcast(r) : null;
  }
  async setBroadcastSent(id: string, sent: number) {
    await this.db.query("update public.push_broadcasts set sent = $2 where id = $1", [id, sent]);
  }
  async listBroadcasts(limit: number) {
    const res = await this.db.query<Raw>("select * from public.push_broadcasts order by created_at desc limit $1", [limit]);
    return res.rows.map(mapBroadcast);
  }
  async rateOrder(customerId: string, orderId: string, rating: number, comment: string | null) {
    const r = await this.one("select public.rate_order($1, $2, $3, $4) as result", [customerId, orderId, rating, comment]);
    return rateOrderResult(r!.result as { ok: boolean; code?: string });
  }
  async ratingOverview(limit: number) {
    return mapRatingOverview((await this.one("select public.rating_overview($1) as result", [limit]))!.result as Raw);
  }
  async salesReport(range: SalesRange, from: Date, to: Date, prevFrom: Date, prevTo: Date, timeZone: string) {
    const r = await this.one("select public.sales_report($1, $2, $3, $4, $5) as result", [
      from.toISOString(),
      to.toISOString(),
      prevFrom.toISOString(),
      prevTo.toISOString(),
      timeZone,
    ]);
    return mapSalesReport(range, r!.result as Raw);
  }
  async serviceReport(from: Date, to: Date, prevFrom: Date, prevTo: Date) {
    const r = await this.one("select public.service_report($1, $2, $3, $4) as result", [
      from.toISOString(),
      to.toISOString(),
      prevFrom.toISOString(),
      prevTo.toISOString(),
    ]);
    return mapServiceReport(r!.result as Raw);
  }
  async orderSummary(from: Date, to: Date) {
    return mapOrderSummary((await this.one("select public.order_summary($1, $2) as result", [from.toISOString(), to.toISOString()]))!.result as Raw);
  }
  async claimDailySummary(businessDate: string) {
    return Boolean((await this.one("select public.claim_daily_summary($1) as claimed", [businessDate]))!.claimed);
  }
  async deleteCustomerAccount(userId: string): Promise<DeleteAccountResult> {
    const r = await this.one("select public.delete_customer_account($1) as result", [userId]);
    const result = r!.result as { ok: boolean; code?: string };
    if (!result.ok) return { ok: false, code: deleteAccountCode(result.code) };
    await this.completeAccountDeletions();
    return { ok: true, pending: false };
  }
  async completeAccountDeletions(limit = 20) {
    const rows = await this.db.query<{ user_id: string }>(
      "select user_id from public.account_deletion_requests where completed_at is null order by last_attempt_at nulls first limit $1", [limit],
    );
    for (const row of rows.rows) {
      await this.db.query("delete from auth.users where id = $1", [row.user_id]);
      await this.db.query("update public.account_deletion_requests set completed_at = now(), last_attempt_at = now() where user_id = $1", [row.user_id]);
    }
    return { completed: rows.rows.length, pending: 0 };
  }
  async listPlaces(userId: string) {
    return (await this.one("select public.places_list($1) as r", [userId]))!.r as SavedPlace[];
  }
  async savePlace(userId: string, id: string | null, input: PlaceInput) {
    const r = await this.one("select public.place_save($1, $2, $3, $4, $5, $6, $7, $8) as r", [
      userId,
      id,
      input.kind,
      input.label,
      input.address,
      input.details,
      input.lat,
      input.lng,
    ]);
    return savePlaceResult(r!.r);
  }
  async deletePlace(userId: string, id: string) {
    return (await this.one("select public.place_delete($1, $2) as r", [userId, id]))!.r === true;
  }
  async listCars(userId: string) {
    return (await this.one("select public.cars_list($1) as r", [userId]))!.r as SavedCar[];
  }
  async saveCar(userId: string, id: string | null, car: CarDetails) {
    const r = await this.one("select public.car_save($1, $2, $3, $4, $5, $6, $7) as r", [
      userId,
      id,
      car.name,
      car.color,
      car.colorName,
      car.plateLetters,
      car.plateNumbers,
    ]);
    return saveCarResult(r!.r);
  }
  async deleteCar(userId: string, id: string) {
    return (await this.one("select public.car_delete($1, $2) as r", [userId, id]))!.r === true;
  }
  async setDisplayName(userId: string, name: string) {
    const r = (await this.one("select public.set_display_name($1, $2) as r", [userId, name]))!.r as { ok: boolean; passSerial?: string | null };
    return r.ok ? { passSerial: r.passSerial ?? null } : (false as const);
  }
  async walletPushTargets(serial: string) {
    const res = await this.db.query<Raw>(
      `select r.device_library_identifier, d.push_token from public.wallet_registrations r
       join public.wallet_devices d using (device_library_identifier) where r.pass_serial = $1`,
      [serial],
    );
    return res.rows.map((r) => ({ deviceLibraryIdentifier: String(r.device_library_identifier), pushToken: String(r.push_token) }));
  }
  async walletDeleteDevice(device: string) {
    await this.db.query("delete from public.wallet_devices where device_library_identifier = $1", [device]);
  }
  async walletDeviceCount(serial: string) {
    const r = await this.one("select count(*)::int as n from public.wallet_registrations where pass_serial = $1", [serial]);
    return Number(r!.n);
  }
}
