import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { MenuItem, MenuResponse, Order } from "../../src/shared/ordering";
import type { PgliteRepository } from "../helpers/pglite-repository";
import { bearer, buildTestApp, testEnv } from "../helpers/app";
import { createAuthUser, createTestDb } from "../helpers/db";

const ALL_DAY = Array.from({ length: 7 }, () => ({ closed: false, open: "00:00", close: "00:00" }));

let db: PGlite;
let app: ReturnType<typeof buildTestApp>["app"];
let repo: PgliteRepository;
let staffId: string;
let adminId: string;
let customerId: string;
let waffleId: string;
let drinkId: string;

function send(method: string, path: string, body: unknown, userId: string) {
  return app.request(path, { method, headers: { "content-type": "application/json", ...bearer(userId) }, body: JSON.stringify(body) });
}

async function order(menuItemId: string, quantity: number): Promise<Order> {
  const res = await send("POST", "/api/orders", { items: [{ menuItemId, quantity }], fulfillment: "pickup", phone: "0512345678", idempotencyKey: randomUUID() }, customerId);
  expect(res.status).toBe(201);
  return ((await res.json()) as { order: Order }).order;
}

async function complete(o: Order) {
  for (const status of ["preparing", "ready", "completed"]) {
    expect((await send("POST", `/api/staff/orders/${o.id}/status`, { status }, staffId)).status).toBe(200);
  }
}

/** The till says `inStock` for the waffle. */
const till = (inStock: number | null, tracked = true) =>
  repo.applyLoyverseStock([{ menuItemId: waffleId, variantId: "v-waffle", inStock, tracked }]);

async function row(id: string) {
  const r = await db.query<{ stock_quantity: number | null; stock_source: string; loyverse_in_stock: string | null }>(
    "select stock_quantity, stock_source, loyverse_in_stock from public.menu_items where id = $1",
    [id],
  );
  return r.rows[0]!;
}
const stockOf = async (id: string) => (await row(id)).stock_quantity;

beforeAll(async () => {
  db = await createTestDb();
  ({ app, repo } = buildTestApp(db));
  staffId = (await createAuthUser(db, { email: "staff@lv.test", name: "Staff", role: "staff" })).id;
  adminId = (await createAuthUser(db, { email: "admin@lv.test", name: "Admin", role: "admin" })).id;
  customerId = (await createAuthUser(db, { email: "c@lv.test", name: "Customer" })).id;
  expect((await send("PUT", "/api/admin/settings", { orderingPaused: false, weeklyHours: ALL_DAY }, adminId)).status).toBe(200);
  const menu = (await (await app.request("/api/menu")).json()) as MenuResponse;
  waffleId = menu.items.find((i) => i.category === "dessert")!.id;
  drinkId = menu.items.find((i) => i.category === "drink" && i.options.length === 0)!.id;
});

describe("stock from the Loyverse till", () => {
  it("follows the till's balance, and holds what open app orders took", async () => {
    // 7:00 — ten waffles entered in Loyverse.
    await till(10);
    expect(await row(waffleId)).toMatchObject({ stock_quantity: 10, stock_source: "loyverse" });

    // 7:30 — two sold at the till.
    await till(8);
    expect(await stockOf(waffleId)).toBe(8);

    // 8:00 — an app order for 3: the app sells from 5, the till still says 8.
    const sara = await order(waffleId, 3);
    expect(await stockOf(waffleId)).toBe(5);
    await till(8);
    expect(await stockOf(waffleId)).toBe(5);

    // 8:10 — completed: until the receipt is confirmed it is still held.
    await complete(sara);
    await till(8);
    expect(await stockOf(waffleId)).toBe(5);

    // The receipt lands, the till takes 3 off: 5, not 2 (no double count).
    await repo.markOrderSentToLoyverse(sara.id, "1-1001");
    await till(5);
    expect(await stockOf(waffleId)).toBe(5);
  });

  it("gives a cancelled order's items back without touching the till", async () => {
    await till(5);
    const khalid = await order(waffleId, 2);
    expect(await stockOf(waffleId)).toBe(3);
    expect((await send("POST", `/api/orders/${khalid.id}/cancel`, {}, customerId)).status).toBe(200);
    expect(await stockOf(waffleId)).toBe(5);
    await till(5);
    expect(await stockOf(waffleId)).toBe(5);
  });

  it("sells out at 0, and refuses orders past the till's count", async () => {
    await till(1);
    const tooMany = await send("POST", "/api/orders", { items: [{ menuItemId: waffleId, quantity: 2 }], fulfillment: "pickup", phone: "0512345678", idempotencyKey: randomUUID() }, customerId);
    expect(tooMany.status).toBe(409);
    expect(((await tooMany.json()) as { error: { code: string } }).error.code).toBe("NOT_ENOUGH_STOCK");

    await till(0);
    const menu = (await (await app.request("/api/menu")).json()) as MenuResponse;
    expect(menu.items.find((i) => i.id === waffleId)).toMatchObject({ isAvailable: false, stockQuantity: 0 });
  });

  it("reads negative balances as 0, rounds fractions down and caps the count", async () => {
    await till(-1);
    expect(await stockOf(waffleId)).toBe(0);
    await till(2.7);
    expect(await row(waffleId)).toMatchObject({ stock_quantity: 2, loyverse_in_stock: "2.7" });
    await till(20000);
    expect(await stockOf(waffleId)).toBe(9999);
  });

  it("stops holding a completed order that never reached the till after 15 minutes", async () => {
    await till(6);
    const o = await order(waffleId, 2);
    await complete(o);
    await till(6);
    expect(await stockOf(waffleId)).toBe(4);
    await db.query("update public.orders set completed_at = now() - interval '16 minutes' where id = $1", [o.id]);
    await till(6);
    expect(await stockOf(waffleId)).toBe(6);
  });

  it("keeps the till's count out of staff hands, but not hand-counted items", async () => {
    await till(4);
    const res = await send("POST", `/api/staff/menu/${waffleId}/stock`, { quantity: 9 }, staffId);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("STOCK_FROM_LOYVERSE");
    expect(await stockOf(waffleId)).toBe(4);

    expect((await send("POST", `/api/staff/menu/${drinkId}/stock`, { quantity: 7 }, staffId)).status).toBe(200);
    // A sync that doesn't mention the drink leaves it alone.
    await till(4);
    expect(await row(drinkId)).toMatchObject({ stock_quantity: 7, stock_source: "manual" });

    const staffMenu = (await (await app.request("/api/staff/menu", { headers: bearer(staffId) })).json()) as { items: MenuItem[] };
    const waffle = staffMenu.items.find((i) => i.id === waffleId)!;
    expect(waffle.stockSource).toBe("loyverse");
    expect(waffle.stockSyncedAt).toEqual(expect.any(String));
  });

  it("lets the admin set the count by hand over a wrong till count, until handed back", async () => {
    // The till says 8, but the app shows sold out.
    await till(8);
    await db.query("update public.menu_items set stock_quantity = 0 where id = $1", [waffleId]);

    // Staff can't take it over; the admin can.
    expect((await send("POST", `/api/admin/menu/${waffleId}/stock-override`, { quantity: 8 }, staffId)).status).toBe(403);
    const res = await send("POST", `/api/admin/menu/${waffleId}/stock-override`, { quantity: 8 }, adminId);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { item: MenuItem }).item).toMatchObject({ stockSource: "override", stockQuantity: 8, tillInStock: 8 });

    // The sync no longer touches the count, only notes what the till says.
    await till(0);
    expect(await row(waffleId)).toMatchObject({ stock_quantity: 8, stock_source: "override", loyverse_in_stock: "0" });
    // Tracking switched off in Loyverse doesn't undo it either.
    await repo.applyLoyverseStock([{ menuItemId: waffleId, variantId: null, inStock: null, tracked: false }]);
    expect(await row(waffleId)).toMatchObject({ stock_quantity: 8, stock_source: "override" });

    // Orders take from it, and staff can top it up, but not stop counting it.
    await order(waffleId, 3);
    expect(await stockOf(waffleId)).toBe(5);
    expect((await send("POST", `/api/staff/menu/${waffleId}/stock`, { quantity: 6 }, staffId)).status).toBe(200);
    expect(await stockOf(waffleId)).toBe(6);
    const stop = await send("POST", `/api/staff/menu/${waffleId}/stock`, { quantity: null }, staffId);
    expect(stop.status).toBe(409);
    expect(((await stop.json()) as { error: { code: string } }).error.code).toBe("STOCK_OVERRIDE_ACTIVE");

    // Customers never see the till's number.
    const menu = (await (await app.request("/api/menu")).json()) as MenuResponse;
    expect(menu.items.find((i) => i.id === waffleId)?.tillInStock).toBeNull();

    // Handed back: uncounted until the till is read again, then it follows the till.
    const back = await send("POST", `/api/admin/menu/${waffleId}/stock-override`, { quantity: null }, adminId);
    expect(back.status).toBe(200);
    expect(await row(waffleId)).toMatchObject({ stock_quantity: null, stock_source: "manual" });
    await till(4);
    // 4 in the till, 3 held by the open order.
    expect(await row(waffleId)).toMatchObject({ stock_quantity: 1, stock_source: "loyverse" });
  });

  it("goes back to uncounted when tracking is switched off in Loyverse", async () => {
    await till(4);
    expect(await repo.applyLoyverseStock([{ menuItemId: waffleId, variantId: null, inStock: null, tracked: false }])).toMatchObject({ released: 1 });
    expect(await row(waffleId)).toMatchObject({ stock_quantity: null, stock_source: "manual", loyverse_in_stock: null });
    // Staff can count it by hand again.
    expect((await send("POST", `/api/staff/menu/${waffleId}/stock`, { quantity: 3 }, staffId)).status).toBe(200);
  });

  it("is not callable by the app's own users", async () => {
    await db.exec("set role authenticated");
    try {
      await expect(db.query("select public.apply_loyverse_stock('[]'::jsonb, 15)")).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec("reset role");
    }
  });
});

describe("Loyverse stock webhook", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("answers only on the secret URL, and then re-reads the till", async () => {
    const env = testEnv({ LOYVERSE_ACCESS_TOKEN: "lv-token", LOYVERSE_WEBHOOK_SECRET: "s3cret-path" });
    const hooked = buildTestApp(db, env).app;
    const fetchMock = vi.fn(() => Promise.resolve(new Response("{}", { status: 503 })));
    vi.stubGlobal("fetch", fetchMock);

    const post = (path: string) => hooked.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }, env);
    expect((await post("/api/integrations/loyverse/stock/wrong")).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();

    expect((await post("/api/integrations/loyverse/stock/s3cret-path")).status).toBe(200);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());

    // No secret set: no webhook at all.
    const offEnv = testEnv({ LOYVERSE_ACCESS_TOKEN: "lv-token" });
    const off = buildTestApp(db, offEnv).app;
    expect((await off.request("/api/integrations/loyverse/stock/s3cret-path", { method: "POST", body: "{}" }, offEnv)).status).toBe(404);
  });
});
