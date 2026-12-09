import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Broadcast, Discount, NotificationPrefs, Order, OrderStatus, RatingOverview, SalesRange, SalesReport, ServiceReport, ShopSettings, StockSource } from "../../shared/ordering";
import { MENU_IMAGE_BUCKET, isDiscountLive } from "../../shared/ordering";
import type { SavedPlace } from "../../shared/types";
import type { CarDetails, SavedCar } from "../../shared/cars";
import {
  loyverseLevelsJson,
  mapAccount,
  mapBroadcast,
  mapMenuItem,
  mapNotificationPrefs,
  mapOrder,
  mapOrderSummary,
  mapRatingOverview,
  DISCOUNT_COLUMNS,
  mapDiscount,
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
} from "./mappers";
import type {
  AccountRow,
  ApplyActionParams,
  ApplyActionResult,
  CancelBroadcastResult,
  CreateStaffParams,
  CreateStaffResult,
  DashboardStatsRow,
  DeleteAccountResult,
  ListOrdersParams,
  OrderHistoryParams,
  LoyverseStockLevel,
  MenuItemInput,
  MenuItemRow,
  OrderRpcResult,
  OrderSummary,
  PauseStaffResult,
  PlaceInput,
  PlaceOrderParams,
  ProfileRow,
  PushDevice,
  PushLang,
  PushTarget,
  RateOrderResult,
  RemoveStaffResult,
  ResetShopResult,
  Repository,
  SetStaffPasswordResult,
  StaffAlertKind,
  WebPushKeyPair,
} from "./repository";
import { deleteAccountCode, saveCarResult, savePlaceResult, staffPauseBlock } from "./repository";

type Raw = Record<string, unknown>;
const BROADCAST_COLUMNS = "id, title, body, recipients, sent, created_at, scheduled_at, started_at, finished_at, cancelled_at";
type DbError = { message: string; code?: string } | null;
/** supabase-js returns `any` data for an untyped schema; narrow it explicitly. */
type DbResult = { data: unknown; error: DbError; count?: number | null };

const MENU_SELECT =
  "id, name_ar, name_en, description_ar, category, price_halalas, image_path, is_available, is_archived, sort_order, option_label, options, calories, description_en, option_label_en, is_best_seller, stock_quantity, stock_source, loyverse_in_stock, loyverse_synced_at";
const SETTINGS_SELECT =
  "ordering_paused, pickup_enabled, curbside_enabled, delivery_enabled, delivery_fee_halalas, delivery_min_order_halalas, weekly_hours";

const ACCOUNT_SELECT =
  "id, user_id, member_id, stamp_count, reward_available, membership_status, pass_serial, qr_token_id, wallet_updated_at, last_mutation_at, cancelled_at, created_at, profiles!inner(display_name, email)";

export class RepositoryError extends Error {
  constructor(operation: string, cause: { message?: string; code?: string } | null) {
    // Only the operation name and a Postgres error code leave this class.
    super(`repository operation failed: ${operation}${cause?.code ? ` (${cause.code})` : ""}`);
    this.name = "RepositoryError";
  }
}

/**
 * Service-role Supabase access. Only ever instantiated inside the Worker; the
 * key never reaches the browser. Authorization is enforced by the HTTP layer
 * AND again inside the SQL functions (defense in depth).
 */
export class SupabaseRepository implements Repository {
  private readonly db: SupabaseClient;

  constructor(url: string, serviceRoleKey: string) {
    // Untyped schema (no generated Database type): every result is narrowed
    // through DbResult + the mappers instead.
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
    this.db = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { headers: { "x-client-info": "hollow-rewards-worker" } },
    });
  }

  private async rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    const { data, error } = (await this.db.rpc(name, args)) as DbResult;
    if (error) throw new RepositoryError(name, error);
    return data;
  }

  async benefits(action: string, actorId: string, payload: Record<string, unknown>): Promise<unknown> {
    return this.rpc("benefits", { p_action: action, p_actor: actorId, p_data: payload });
  }

  async getProfile(userId: string): Promise<ProfileRow | null> {
    const { data, error } = (await this.db
      .from("profiles")
      .select("id, display_name, email, role, email_confirmed_at, disabled_at, staff_paused, created_at")
      .eq("id", userId)
      .maybeSingle()) as DbResult;
    if (error) throw new RepositoryError("getProfile", error);
    return data ? mapProfile(data as Raw) : null;
  }

  async ensureLoyaltyAccount(userId: string): Promise<void> {
    await this.rpc("ensure_loyalty_account", { p_user_id: userId });
  }

  private async accountBy(column: string, value: string): Promise<AccountRow | null> {
    const { data, error } = (await this.db.from("loyalty_accounts").select(ACCOUNT_SELECT).eq(column, value).maybeSingle()) as DbResult;
    if (error) throw new RepositoryError(`accountBy:${column}`, error);
    return data ? mapAccount(data as Raw) : null;
  }

  getAccountByUserId(userId: string) {
    return this.accountBy("user_id", userId);
  }
  getAccountById(accountId: string) {
    return this.accountBy("id", accountId);
  }
  getAccountByMemberId(memberId: string) {
    return this.accountBy("member_id", memberId);
  }
  getAccountByQrTokenId(qrTokenId: string) {
    return this.accountBy("qr_token_id", qrTokenId);
  }
  getAccountBySerial(passSerial: string) {
    return this.accountBy("pass_serial", passSerial);
  }

  async applyLoyaltyAction(p: ApplyActionParams): Promise<ApplyActionResult> {
    const data = await this.rpc("apply_loyalty_action", {
      p_actor_id: p.actorId,
      p_account_id: p.accountId,
      p_action: p.action,
      p_quantity: p.quantity ?? null,
      p_target_stamp_count: p.targetStampCount ?? null,
      p_idempotency_key: p.idempotencyKey ?? null,
      p_confirm_recent: p.confirmRecent ?? false,
      p_recent_window_seconds: p.recentWindowSeconds,
      p_source: p.source ?? "dashboard",
    });
    return data as ApplyActionResult;
  }

  async searchCustomers(query: string, limit: number, offset: number, includeEmail: boolean) {
    const data = await this.rpc("search_customers", {
      p_query: query,
      p_limit: limit,
      p_offset: offset,
      p_include_email: includeEmail,
    });
    const rows = (data ?? []) as Raw[];
    return { rows: rows.map(mapSearchRow), total: totalFrom(rows) };
  }

  async listTransactions(accountId: string | null, limit: number, offset: number) {
    const data = await this.rpc("list_loyalty_transactions", {
      p_account_id: accountId,
      p_limit: limit,
      p_offset: offset,
    });
    const rows = (data ?? []) as Raw[];
    return { rows: rows.map(mapTransaction), total: totalFrom(rows) };
  }

  async getDashboardStats(timeZone: string): Promise<DashboardStatsRow> {
    const data = await this.rpc("admin_dashboard_stats", { p_time_zone: timeZone });
    return data as DashboardStatsRow;
  }

  async listStaff(): Promise<ProfileRow[]> {
    const { data, error } = (await this.db
      .from("profiles")
      .select("id, display_name, email, role, email_confirmed_at, disabled_at, staff_paused, created_at")
      .in("role", ["staff", "admin"])
      .or("disabled_at.is.null,staff_paused.eq.true")
      .order("created_at", { ascending: true })
      .limit(500)) as DbResult;
    if (error) throw new RepositoryError("listStaff", error);
    return ((data ?? []) as Raw[]).map(mapProfile);
  }

  async createStaffUser(p: CreateStaffParams): Promise<CreateStaffResult> {
    const { data, error } = await this.db.auth.admin.createUser({
      email: p.email,
      password: p.password,
      email_confirm: true,
      user_metadata: { display_name: p.displayName },
      // app_metadata is only writable with the service-role key; the
      // on_auth_user_created trigger reads it to assign the staff role.
      app_metadata: { hollow_role: "staff" },
    });
    if (error) {
      const code = (error as { code?: string }).code;
      if (code === "email_exists" || /already (been )?registered/i.test(error.message)) {
        return { ok: false, code: "EMAIL_EXISTS" };
      }
      if (code === "weak_password") return { ok: false, code: "WEAK_PASSWORD" };
      throw new RepositoryError("createStaffUser", { code });
    }
    // Supabase writes app_metadata after the insert trigger runs; set the
    // role explicitly too (the role-sync trigger also handles it).
    const { error: roleError } = (await this.db.from("profiles").update({ role: "staff" }).eq("id", data.user.id)) as DbResult;
    if (roleError) throw new RepositoryError("createStaffUser:role", roleError);
    return { ok: true, userId: data.user.id };
  }

  async removeStaffUser(userId: string): Promise<RemoveStaffResult> {
    const profile = await this.getProfile(userId);
    if (!profile) return { ok: false, code: "NOT_FOUND" };
    if (profile.role !== "staff") return { ok: false, code: "NOT_STAFF" };
    if (profile.disabledAt !== null && !profile.staffPaused) return { ok: false, code: "ALREADY_REMOVED" };

    // A paused account is already disabled: removing it only takes it off the list.
    const update = profile.staffPaused ? { staff_paused: false } : { disabled_at: new Date().toISOString() };
    let query = this.db.from("profiles").update(update).eq("id", userId).eq("role", "staff");
    query = profile.staffPaused ? query.eq("staff_paused", true) : query.is("disabled_at", null);
    const { error } = (await query) as DbResult;
    if (error) throw new RepositoryError("removeStaffUser", error);
    return { ok: true };
  }

  async setStaffPaused(userId: string, paused: boolean): Promise<PauseStaffResult> {
    const profile = await this.getProfile(userId);
    const blocked = staffPauseBlock(profile, paused);
    if (blocked) return { ok: false, code: blocked };
    const update = paused ? { disabled_at: new Date().toISOString(), staff_paused: true } : { disabled_at: null, staff_paused: false };
    let query = this.db.from("profiles").update(update).eq("id", userId).eq("role", "staff");
    query = paused ? query.is("disabled_at", null) : query.eq("staff_paused", true);
    const { error } = (await query) as DbResult;
    if (error) throw new RepositoryError("setStaffPaused", error);
    return { ok: true };
  }

  async setStaffPassword(userId: string, password: string): Promise<SetStaffPasswordResult> {
    const profile = await this.getProfile(userId);
    if (!profile) return { ok: false, code: "NOT_FOUND" };
    if (profile.role !== "staff") return { ok: false, code: "NOT_STAFF" };
    if (profile.disabledAt !== null && !profile.staffPaused) return { ok: false, code: "ALREADY_REMOVED" };
    const { error } = await this.db.auth.admin.updateUserById(userId, { password });
    if (error) {
      const code = (error as { code?: string }).code;
      if (code === "weak_password") return { ok: false, code: "WEAK_PASSWORD" };
      throw new RepositoryError("setStaffPassword", { code });
    }
    return { ok: true };
  }

  async resetShopData(actorId: string): Promise<ResetShopResult> {
    return (await this.rpc("reset_shop_data", { p_actor: actorId })) as ResetShopResult;
  }

  async listMenuItems(includeArchived: boolean): Promise<MenuItemRow[]> {
    let query = this.db.from("menu_items").select(MENU_SELECT).is("deleted_at", null);
    if (!includeArchived) query = query.eq("is_archived", false);
    const { data, error } = (await query
      .order("category", { ascending: true })
      .order("sort_order", { ascending: true })
      .order("name_ar", { ascending: true })
      .limit(500)) as DbResult;
    if (error) throw new RepositoryError("listMenuItems", error);
    return ((data ?? []) as Raw[]).map(mapMenuItem);
  }

  async getMenuItem(id: string): Promise<MenuItemRow | null> {
    const { data, error } = (await this.db.from("menu_items").select(MENU_SELECT).eq("id", id).maybeSingle()) as DbResult;
    if (error) throw new RepositoryError("getMenuItem", error);
    return data ? mapMenuItem(data as Raw) : null;
  }

  async applyLoyverseStock(levels: LoyverseStockLevel[], holdMinutes = 15): Promise<{ updated: number; released: number }> {
    const data = (await this.rpc("apply_loyverse_stock", { p_levels: loyverseLevelsJson(levels), p_hold_minutes: holdMinutes })) as Raw;
    return { updated: Number(data?.updated ?? 0), released: Number(data?.released ?? 0) };
  }

  async markOrderSentToLoyverse(orderId: string, receiptNumber: string): Promise<void> {
    const { error } = (await this.db
      .from("orders")
      .update({ loyverse_receipt_number: receiptNumber.slice(0, 64), loyverse_sent_at: new Date().toISOString() })
      .eq("id", orderId)) as DbResult;
    if (error) throw new RepositoryError("markOrderSentToLoyverse", error);
  }

  async createMenuItem(input: MenuItemInput): Promise<MenuItemRow> {
    const { data, error } = (await this.db.from("menu_items").insert(menuItemColumns(input)).select(MENU_SELECT).single()) as DbResult;
    if (error) throw new RepositoryError("createMenuItem", error);
    return mapMenuItem(data as Raw);
  }

  async updateMenuItem(id: string, patch: Partial<MenuItemInput> & { imagePath?: string | null; stockQuantity?: number | null; stockSource?: StockSource }): Promise<MenuItemRow | null> {
    const { data, error } = (await this.db
      .from("menu_items")
      .update(menuItemColumns(patch))
      .eq("id", id)
      .select(MENU_SELECT)
      .maybeSingle()) as DbResult;
    if (error) throw new RepositoryError("updateMenuItem", error);
    return data ? mapMenuItem(data as Raw) : null;
  }

  async deleteMenuItem(id: string): Promise<"deleted" | "kept" | null> {
    const gone = (await this.db.from("menu_items").delete().eq("id", id).select("id")) as DbResult;
    if (!gone.error) return (gone.data as Raw[] | null)?.length ? "deleted" : null;
    // Past orders point at it (restrict_violation, or foreign_key_violation): keep it for them, out of sight.
    if (gone.error.code !== "23001" && gone.error.code !== "23503") throw new RepositoryError("deleteMenuItem", gone.error);
    const kept = (await this.db
      .from("menu_items")
      .update({ deleted_at: new Date().toISOString(), is_archived: true })
      .eq("id", id)
      .select("id")) as DbResult;
    if (kept.error) throw new RepositoryError("deleteMenuItem", kept.error);
    return (kept.data as Raw[] | null)?.length ? "kept" : null;
  }

  async uploadMenuImage(path: string, bytes: Uint8Array, contentType: string): Promise<void> {
    const { error } = await this.db.storage.from(MENU_IMAGE_BUCKET).upload(path, bytes, {
      contentType,
      upsert: false,
      cacheControl: "31536000",
    });
    if (error) throw new RepositoryError("uploadMenuImage", { code: (error as { statusCode?: string }).statusCode });
  }

  async deleteMenuImage(path: string): Promise<void> {
    const { error } = await this.db.storage.from(MENU_IMAGE_BUCKET).remove([path]);
    if (error) throw new RepositoryError("deleteMenuImage", { code: (error as { statusCode?: string }).statusCode });
  }

  async getShopSettings(): Promise<ShopSettings> {
    const { data, error } = (await this.db.from("shop_settings").select(SETTINGS_SELECT).eq("id", 1).single()) as DbResult;
    if (error) throw new RepositoryError("getShopSettings", error);
    return mapShopSettings(data as Raw);
  }

  async updateShopSettings(patch: Partial<ShopSettings>): Promise<ShopSettings> {
    const { data, error } = (await this.db
      .from("shop_settings")
      .update(shopSettingsColumns(patch))
      .eq("id", 1)
      .select(SETTINGS_SELECT)
      .single()) as DbResult;
    if (error) throw new RepositoryError("updateShopSettings", error);
    return mapShopSettings(data as Raw);
  }

  async getDiscount(): Promise<Discount | null> {
    const { data, error } = (await this.db.from("shop_settings").select(DISCOUNT_COLUMNS).eq("id", 1).single()) as DbResult;
    if (error) throw new RepositoryError("getDiscount", error);
    return mapDiscount(data as Raw);
  }

  async setDiscount(d: Omit<Discount, "startedAt"> | null): Promise<Discount | null> {
    const current = await this.getDiscount();
    const startedAt = d && isDiscountLive(current, Date.now()) ? current.startedAt : new Date().toISOString();
    const { data, error } = (await this.db
      .from("shop_settings")
      .update(
        d
          ? { discount_percent: d.percent, discount_scope: d.scope, discount_item_ids: d.scope === "items" ? d.itemIds : [], discount_ends_at: d.endsAt, discount_started_at: startedAt }
          : { discount_percent: null, discount_item_ids: [], discount_ends_at: null, discount_started_at: null },
      )
      .eq("id", 1)
      .select(DISCOUNT_COLUMNS)
      .single()) as DbResult;
    if (error) throw new RepositoryError("setDiscount", error);
    return mapDiscount(data as Raw);
  }

  async isShopOpen(timeZone: string): Promise<boolean> {
    return Boolean(await this.rpc("shop_is_open", { p_at: new Date().toISOString(), p_time_zone: timeZone }));
  }

  async placeOrder(p: PlaceOrderParams): Promise<OrderRpcResult> {
    if (p.couponCode || p.giftCups || p.useBalance) return await this.benefits("place", p.customerId, p as unknown as Record<string, unknown>) as OrderRpcResult;
    const data = await this.rpc("place_order", {
      p_customer_id: p.customerId,
      p_items: p.items.map((i) => ({ menu_item_id: i.menuItemId, quantity: i.quantity, note: i.note, option_id: i.optionId })),
      p_fulfillment: p.fulfillment,
      p_phone: p.phone,
      p_car_description: p.carDescription,
      p_delivery_address: p.deliveryAddress,
      p_delivery_lat: p.deliveryLat,
      p_delivery_lng: p.deliveryLng,
      p_note: p.note,
      p_use_reward: p.useReward,
      p_idempotency_key: p.idempotencyKey,
      p_time_zone: p.timeZone,
    });
    return data as OrderRpcResult;
  }

  async setOrderStatus(actorId: string, orderId: string, status: OrderStatus, cancelReason: string | null): Promise<OrderRpcResult> {
    const data = await this.rpc("set_order_status", {
      p_actor_id: actorId,
      p_order_id: orderId,
      p_status: status,
      p_cancel_reason: cancelReason,
    });
    return data as OrderRpcResult;
  }

  async customerOrderAction(customerId: string, orderId: string, action: "cancel" | "arrived"): Promise<OrderRpcResult> {
    const data = await this.rpc("customer_order_action", { p_customer_id: customerId, p_order_id: orderId, p_action: action });
    return data as OrderRpcResult;
  }

  async listOrders(p: ListOrdersParams): Promise<Order[]> {
    const data = await this.rpc("list_orders", {
      p_customer_id: p.customerId ?? null,
      p_order_id: p.orderId ?? null,
      p_scope: p.scope,
      p_recent_minutes: p.recentMinutes ?? 120,
      p_limit: p.limit ?? 50,
    });
    return ((data ?? []) as Raw[]).map(mapOrder);
  }

  async orderHistory(p: OrderHistoryParams) {
    const data = await this.rpc("order_history", {
      p_from: p.from?.toISOString() ?? null,
      p_to: p.to?.toISOString() ?? null,
      p_status: p.status,
      p_search: p.search,
      p_limit: p.limit,
      p_offset: p.offset,
    });
    return mapOrderHistory(data as Raw);
  }

  async registerPushDevice(userId: string, token: string, lang: PushLang): Promise<void> {
    const { error } = (await this.db
      .from("push_devices")
      .upsert({ token, user_id: userId, platform: "ios", lang }, { onConflict: "token" })) as DbResult;
    if (error) throw new RepositoryError("registerPushDevice", error);
  }

  async registerWebPushDevice(userId: string, token: string, sub: { endpoint: string; p256dh: string; auth: string }, lang: PushLang): Promise<void> {
    const { error } = (await this.db.from("push_devices").upsert(
      { token, user_id: userId, platform: "web", lang, web_endpoint: sub.endpoint, web_p256dh: sub.p256dh, web_auth: sub.auth },
      { onConflict: "token" },
    )) as DbResult;
    if (error) throw new RepositoryError("registerWebPushDevice", error);
  }

  async unregisterPushDevice(userId: string, token: string): Promise<void> {
    const { error } = (await this.db.from("push_devices").delete().eq("token", token).eq("user_id", userId)) as DbResult;
    if (error) throw new RepositoryError("unregisterPushDevice", error);
  }

  async pushDevicesForOrder(orderId: string): Promise<PushDevice[]> {
    const { data, error } = (await this.db.from("orders").select("customer_id").eq("id", orderId).maybeSingle()) as DbResult;
    if (error) throw new RepositoryError("pushDevicesForOrder:order", error);
    const customerId = (data as Raw | null)?.customer_id;
    if (typeof customerId !== "string") return [];
    const res = (await this.db
      .from("push_devices")
      .select("token, lang, platform, web_endpoint, web_p256dh, web_auth")
      .eq("user_id", customerId)
      .limit(20)) as DbResult;
    if (res.error) throw new RepositoryError("pushDevicesForOrder", res.error);
    return ((res.data ?? []) as Raw[]).map(mapPushDevice);
  }

  async getWebPushKeys(): Promise<WebPushKeyPair | null> {
    const { data, error } = (await this.db.from("web_push_keys").select("public_key, private_jwk").eq("id", 1).maybeSingle()) as DbResult;
    if (error) throw new RepositoryError("getWebPushKeys", error);
    const row = data as Raw | null;
    return row ? { publicKey: String(row.public_key), privateJwk: row.private_jwk as JsonWebKey } : null;
  }

  async saveWebPushKeys(keys: WebPushKeyPair): Promise<WebPushKeyPair> {
    const { error } = (await this.db
      .from("web_push_keys")
      .upsert({ id: 1, public_key: keys.publicKey, private_jwk: keys.privateJwk }, { onConflict: "id", ignoreDuplicates: true })) as DbResult;
    if (error) throw new RepositoryError("saveWebPushKeys", error);
    const kept = await this.getWebPushKeys();
    if (!kept) throw new RepositoryError("saveWebPushKeys:read", { message: "missing after insert" });
    return kept;
  }

  async deletePushToken(token: string): Promise<void> {
    const { error } = (await this.db.from("push_devices").delete().eq("token", token)) as DbResult;
    if (error) throw new RepositoryError("deletePushToken", error);
  }

  async saveLiveActivity(orderId: string, token: string, lang: PushLang): Promise<void> {
    const { error } = (await this.db
      .from("live_activities")
      .upsert({ push_token: token, order_id: orderId, lang }, { onConflict: "push_token" })) as DbResult;
    if (error) throw new RepositoryError("saveLiveActivity", error);
  }

  async liveActivitiesForOrder(orderId: string): Promise<{ token: string; lang: PushLang }[]> {
    const { data, error } = (await this.db.from("live_activities").select("push_token, lang").eq("order_id", orderId).limit(10)) as DbResult;
    if (error) throw new RepositoryError("liveActivitiesForOrder", error);
    return ((data ?? []) as Raw[]).map((r) => ({ token: String(r.push_token), lang: r.lang === "en" ? "en" : "ar" }));
  }

  async deleteLiveActivities(orderId: string, token?: string): Promise<void> {
    let query = this.db.from("live_activities").delete().eq("order_id", orderId);
    if (token) query = query.eq("push_token", token);
    const { error } = (await query) as DbResult;
    if (error) throw new RepositoryError("deleteLiveActivities", error);
  }

  async staffPushDevices(kind: StaffAlertKind): Promise<PushDevice[]> {
    const data = await this.rpc("staff_push_devices", { p_kind: kind });
    return (Array.isArray(data) ? (data as Raw[]) : []).map(mapPushDevice);
  }

  async offerPushDevices(after: string | null, limit: number): Promise<PushDevice[]> {
    const data = await this.rpc("offer_push_devices", { p_after: after, p_limit: limit });
    return (Array.isArray(data) ? (data as Raw[]) : []).map(mapPushDevice);
  }

  async offerPushCount(): Promise<number> {
    return Number(await this.rpc("offer_push_count", {}));
  }

  async getNotificationPrefs(userId: string): Promise<NotificationPrefs> {
    const { data, error } = (await this.db
      .from("notification_prefs")
      .select("offers, new_orders, daily_summary, low_ratings")
      .eq("user_id", userId)
      .maybeSingle()) as DbResult;
    if (error) throw new RepositoryError("getNotificationPrefs", error);
    return mapNotificationPrefs(data as Raw | null);
  }

  async setNotificationPrefs(userId: string, patch: Partial<NotificationPrefs>): Promise<NotificationPrefs> {
    const merged = { ...(await this.getNotificationPrefs(userId)), ...patch };
    const { data, error } = (await this.db
      .from("notification_prefs")
      .upsert({ user_id: userId, ...notificationPrefsColumns(merged) }, { onConflict: "user_id" })
      .select("offers, new_orders, daily_summary, low_ratings")
      .single()) as DbResult;
    if (error) throw new RepositoryError("setNotificationPrefs", error);
    return mapNotificationPrefs(data as Raw);
  }

  async createBroadcast(input: { title: string; body: string; sentBy: string; recipients: number; scheduledAt?: Date | null }): Promise<Broadcast> {
    const { data, error } = (await this.db
      .from("push_broadcasts")
      .insert({
        title: input.title,
        body: input.body,
        sent_by: input.sentBy,
        recipients: input.recipients,
        scheduled_at: input.scheduledAt ? input.scheduledAt.toISOString() : null,
      })
      .select(BROADCAST_COLUMNS)
      .single()) as DbResult;
    if (error) throw new RepositoryError("createBroadcast", error);
    return mapBroadcast(data as Raw);
  }

  async getBroadcast(id: string): Promise<Broadcast | null> {
    const { data, error } = (await this.db
      .from("push_broadcasts")
      .select(BROADCAST_COLUMNS)
      .eq("id", id)
      .maybeSingle()) as DbResult;
    if (error) throw new RepositoryError("getBroadcast", error);
    return data ? mapBroadcast(data as Raw) : null;
  }

  async claimDueBroadcast(now: Date): Promise<(Broadcast & { cursor: string | null }) | null> {
    const data = await this.rpc("claim_due_broadcast", { p_now: now.toISOString(), p_lease_seconds: 50 });
    const row = (Array.isArray(data) ? (data as Raw[]) : [])[0];
    return row ? mapScheduledBroadcast(row) : null;
  }

  async advanceBroadcast(id: string, sent: number, cursor: string | null, finished: boolean, now: Date): Promise<void> {
    await this.rpc("advance_broadcast", { p_id: id, p_sent: sent, p_cursor: cursor, p_finished: finished, p_now: now.toISOString() });
  }

  async cancelBroadcast(id: string, now: Date): Promise<CancelBroadcastResult> {
    return (await this.rpc("cancel_broadcast", { p_id: id, p_now: now.toISOString() })) as CancelBroadcastResult;
  }

  async setBroadcastSent(id: string, sent: number): Promise<void> {
    const { error } = (await this.db.from("push_broadcasts").update({ sent }).eq("id", id)) as DbResult;
    if (error) throw new RepositoryError("setBroadcastSent", error);
  }

  async listBroadcasts(limit: number): Promise<Broadcast[]> {
    const { data, error } = (await this.db
      .from("push_broadcasts")
      .select(BROADCAST_COLUMNS)
      .order("created_at", { ascending: false })
      .limit(limit)) as DbResult;
    if (error) throw new RepositoryError("listBroadcasts", error);
    return ((data ?? []) as Raw[]).map(mapBroadcast);
  }

  async rateOrder(customerId: string, orderId: string, rating: number, comment: string | null): Promise<RateOrderResult> {
    const result = (await this.rpc("rate_order", {
      p_customer_id: customerId,
      p_order_id: orderId,
      p_rating: rating,
      p_comment: comment,
    })) as { ok: boolean; code?: string };
    return rateOrderResult(result);
  }

  async ratingOverview(limit: number): Promise<RatingOverview> {
    return mapRatingOverview((await this.rpc("rating_overview", { p_limit: limit })) as Raw);
  }

  async salesReport(range: SalesRange, from: Date, to: Date, prevFrom: Date, prevTo: Date, timeZone: string): Promise<SalesReport> {
    const raw = await this.rpc("sales_report", {
      p_from: from.toISOString(),
      p_to: to.toISOString(),
      p_prev_from: prevFrom.toISOString(),
      p_prev_to: prevTo.toISOString(),
      p_tz: timeZone,
    });
    return mapSalesReport(range, raw as Raw);
  }

  async serviceReport(from: Date, to: Date, prevFrom: Date, prevTo: Date): Promise<ServiceReport> {
    const raw = await this.rpc("service_report", {
      p_from: from.toISOString(),
      p_to: to.toISOString(),
      p_prev_from: prevFrom.toISOString(),
      p_prev_to: prevTo.toISOString(),
    });
    return mapServiceReport(raw as Raw);
  }

  async orderSummary(from: Date, to: Date): Promise<OrderSummary> {
    return mapOrderSummary((await this.rpc("order_summary", { p_from: from.toISOString(), p_to: to.toISOString() })) as Raw);
  }

  async claimDailySummary(businessDate: string): Promise<boolean> {
    return Boolean(await this.rpc("claim_daily_summary", { p_date: businessDate }));
  }

  async deleteCustomerAccount(userId: string): Promise<DeleteAccountResult> {
    const result = (await this.rpc("delete_customer_account", { p_user_id: userId })) as { ok: boolean; code?: string };
    if (!result.ok) return { ok: false, code: deleteAccountCode(result.code) };
    return { ok: true, pending: !(await this.finishAccountDeletion(userId)) };
  }

  /** Hard-delete Auth (identities/sessions included), retaining anonymous sales.
   * A committed queue entry survives a transient API failure or Worker restart.
   */
  private async finishAccountDeletion(userId: string): Promise<boolean> {
    try {
      const attempt = await this.db.from("account_deletion_requests")
        .update({ last_attempt_at: new Date().toISOString() }).eq("user_id", userId).is("completed_at", null);
      if (attempt.error) return false;
      const { error } = await this.db.auth.admin.deleteUser(userId);
      if (error && error.code !== "user_not_found" && error.status !== 404) return false;
      const done = await this.db.from("account_deletion_requests")
        .update({ completed_at: new Date().toISOString() }).eq("user_id", userId);
      return !done.error;
    } catch {
      // Report the pending count to the scheduled job, never swallow the request.
      return false;
    }
  }

  async completeAccountDeletions(limit = 20): Promise<{ completed: number; pending: number }> {
    const { data, error } = await this.db.from("account_deletion_requests")
      .select("user_id").is("completed_at", null)
      .order("last_attempt_at", { ascending: true, nullsFirst: true })
      .limit(Math.min(Math.max(limit, 1), 100));
    if (error) throw new RepositoryError("completeAccountDeletions", error);
    let completed = 0;
    for (const row of (data ?? []) as { user_id: string }[]) {
      if (await this.finishAccountDeletion(row.user_id)) completed += 1;
    }
    return { completed, pending: (data?.length ?? 0) - completed };
  }

  async walletRegisterDevice(device: string, pushToken: string, passTypeIdentifier: string, serial: string) {
    const data = await this.rpc("wallet_register_device", {
      p_device_library_identifier: device,
      p_push_token: pushToken,
      p_pass_type_identifier: passTypeIdentifier,
      p_pass_serial: serial,
    });
    return data as "created" | "exists" | "unknown_pass";
  }

  async walletUnregisterDevice(device: string, passTypeIdentifier: string, serial: string) {
    await this.rpc("wallet_unregister_device", {
      p_device_library_identifier: device,
      p_pass_type_identifier: passTypeIdentifier,
      p_pass_serial: serial,
    });
  }

  async walletUpdatedSerials(device: string, passTypeIdentifier: string, sinceMicros: bigint | null) {
    const data = await this.rpc("wallet_updated_serials", {
      p_device_library_identifier: device,
      p_pass_type_identifier: passTypeIdentifier,
      // Sent as a string so precision is never lost in JSON numbers.
      p_since_micros: sinceMicros === null ? null : sinceMicros.toString(),
    });
    return ((data ?? []) as Raw[]).map((r) => ({ serial: r.pass_serial as string, tag: BigInt(r.update_tag as string | number) }));
  }

  async listPlaces(userId: string) {
    return (await this.rpc("places_list", { p_user_id: userId })) as SavedPlace[];
  }

  async savePlace(userId: string, id: string | null, input: PlaceInput) {
    return savePlaceResult(
      await this.rpc("place_save", {
        p_user_id: userId,
        p_id: id,
        p_kind: input.kind,
        p_label: input.label,
        p_address: input.address,
        p_details: input.details,
        p_lat: input.lat,
        p_lng: input.lng,
      }),
    );
  }

  async deletePlace(userId: string, id: string) {
    return (await this.rpc("place_delete", { p_user_id: userId, p_id: id })) === true;
  }

  async listCars(userId: string) {
    return (await this.rpc("cars_list", { p_user_id: userId })) as SavedCar[];
  }

  async saveCar(userId: string, id: string | null, car: CarDetails) {
    return saveCarResult(
      await this.rpc("car_save", {
        p_user_id: userId,
        p_id: id,
        p_name: car.name,
        p_color: car.color,
        p_color_name: car.colorName,
        p_plate_letters: car.plateLetters,
        p_plate_numbers: car.plateNumbers,
      }),
    );
  }

  async deleteCar(userId: string, id: string) {
    return (await this.rpc("car_delete", { p_user_id: userId, p_id: id })) === true;
  }

  async setDisplayName(userId: string, name: string) {
    const r = (await this.rpc("set_display_name", { p_user_id: userId, p_name: name })) as { ok: boolean; passSerial?: string | null };
    return r.ok ? { passSerial: r.passSerial ?? null } : (false as const);
  }

  async walletPushTargets(serial: string): Promise<PushTarget[]> {
    const { data, error } = (await this.db
      .from("wallet_registrations")
      .select("device_library_identifier, wallet_devices!inner(push_token)")
      .eq("pass_serial", serial)
      .limit(50)) as DbResult;
    if (error) throw new RepositoryError("walletPushTargets", error);
    return ((data ?? []) as Raw[]).map((r) => ({
      deviceLibraryIdentifier: r.device_library_identifier as string,
      pushToken: String((r.wallet_devices as { push_token: string }).push_token),
    }));
  }

  async walletDeleteDevice(device: string) {
    const { error } = (await this.db.from("wallet_devices").delete().eq("device_library_identifier", device)) as DbResult;
    if (error) throw new RepositoryError("walletDeleteDevice", error);
  }

  async walletDeviceCount(serial: string) {
    const { count, error } = (await this.db
      .from("wallet_registrations")
      .select("device_library_identifier", { count: "exact", head: true })
      .eq("pass_serial", serial)) as DbResult;
    if (error) throw new RepositoryError("walletDeviceCount", error);
    return count ?? 0;
  }
}
