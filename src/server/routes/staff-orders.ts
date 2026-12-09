import { Hono } from "hono";
import { z } from "zod";
import { BUSINESS_TIME_ZONE } from "../../shared/constants";
import { MAX_STOCK } from "../../shared/ordering";
import { ApiError } from "../http/errors";
import { repoOf, runInBackground, walletOf, type HonoEnv } from "../http/context";
import { rateLimit, requireRole, requireUser } from "../http/middleware";
import { parseJsonBody, parseWith } from "../http/validation";
import { notifyOrderStatus } from "../push/order-notifications";
import { loyverseSettings, pushOrderToLoyverse } from "../pos/loyverse";
import { syncLoyverseStock } from "../pos/loyverse-stock";
import { throwOrderError, toMenuItem } from "./orders";

const uuid = z.uuid();

const availabilitySchema = z.object({
  isAvailable: z.boolean(),
  /** One origin of the item; without it the whole item is switched. */
  optionId: z.string().min(1).max(40).optional(),
});

/** A count to set (0 = sold out), or null to stop counting the item. */
const stockSchema = z.object({ quantity: z.number().int().min(0).max(MAX_STOCK).nullable() });

const statusSchema = z.object({
  status: z.enum(["preparing", "ready", "out_for_delivery", "completed", "cancelled"]),
  cancelReason: z.string().trim().max(200).optional(),
});

/** The order board: every staff member and admin. */
export const staffOrderRoutes = new Hono<HonoEnv>()
  .use("*", requireUser, requireRole("staff", "admin"), rateLimit("api", "user"))

  .get("/orders", async (c) => {
    const repo = repoOf(c);
    const [items, settings, isOpen] = await Promise.all([
      repo.listOrders({ scope: "active", recentMinutes: 180, limit: 100 }),
      repo.getShopSettings(),
      repo.isShopOpen(BUSINESS_TIME_ZONE),
    ]);
    c.header("Cache-Control", "no-store");
    return c.json({ items, shop: { isOpen, settings } });
  })

  .post("/orders/:id/status", async (c) => {
    const id = parseWith(uuid, c.req.param("id"));
    const body = await parseJsonBody(c, statusSchema);
    const user = c.get("user");
    const repo = repoOf(c);
    const result = await repo.setOrderStatus(user.id, id, body.status, body.cancelReason ?? null);
    if (!result.ok) throwOrderError(result);

    c.get("deps").logger.info("order.status", { orderId: id, status: body.status, actorRole: user.role });
    // Completing an order can add cups or redeem the reward: refresh the pass.
    if (result.loyalty_changed && result.pass_serial) {
      runInBackground(c, walletOf(c).passChanged(result.pass_serial));
    }
    const [order] = await repo.listOrders({ orderId: id, scope: "all", limit: 1 });
    if (!order) throw new ApiError(404, "ORDER_NOT_FOUND");
    const { appPush, webPush, logger } = c.get("deps");
    runInBackground(c, notifyOrderStatus({ repo, appPush, webPush, logger }, order));
    // Paid at the counter: the sale goes to the Loyverse till as a receipt.
    const loyverse = body.status === "completed" ? loyverseSettings(c.env) : null;
    if (loyverse) {
      // Once the till has the receipt it has taken the items off: stop holding them here.
      const onSent = async (receiptNumber: string) => {
        await repo.markOrderSentToLoyverse(order.id, receiptNumber);
        await syncLoyverseStock({ repo, logger, settings: loyverse });
      };
      runInBackground(c, pushOrderToLoyverse({ logger, settings: loyverse, onSent }, order));
    }
    return c.json({ order });
  })

  // Sold out from the board: the items on the menu, and a switch per item or origin.
  .get("/menu", async (c) => {
    const { config } = c.get("deps");
    const rows = await repoOf(c).listMenuItems(false);
    c.header("Cache-Control", "no-store");
    return c.json({ items: rows.map((r) => toMenuItem(config, r)) });
  })

  // Stock count: staff top it up when a fresh batch is ready; orders take from it.
  .post("/menu/:id/stock", async (c) => {
    const id = parseWith(uuid, c.req.param("id"));
    const { quantity } = await parseJsonBody(c, stockSchema);
    const repo = repoOf(c);
    const item = await repo.getMenuItem(id);
    if (!item || item.isArchived) throw new ApiError(404, "NOT_FOUND");
    // The till's count wins: it is changed in Loyverse, and the next sync would undo it here.
    if (item.stockSource === "loyverse") throw new ApiError(409, "STOCK_FROM_LOYVERSE");
    // Set by hand over the till: the number can change, but only the admin hands it back to the till.
    if (item.stockSource === "override" && quantity === null) throw new ApiError(409, "STOCK_OVERRIDE_ACTIVE");
    const row = await repo.updateMenuItem(id, { stockQuantity: quantity });
    if (!row) throw new ApiError(404, "NOT_FOUND");
    c.get("deps").logger.info("menu.stock", { itemId: id, quantity, actor: c.get("user").id });
    return c.json({ item: toMenuItem(c.get("deps").config, row) });
  })

  .post("/menu/:id/availability", async (c) => {
    const id = parseWith(uuid, c.req.param("id"));
    const { isAvailable, optionId } = await parseJsonBody(c, availabilitySchema);
    const repo = repoOf(c);
    const item = await repo.getMenuItem(id);
    if (!item || item.isArchived) throw new ApiError(404, "NOT_FOUND");
    if (optionId !== undefined && !item.options.some((o) => o.id === optionId)) throw new ApiError(404, "NOT_FOUND");
    const row = await repo.updateMenuItem(
      id,
      optionId === undefined ? { isAvailable } : { options: item.options.map((o) => (o.id === optionId ? { ...o, isAvailable } : o)) },
    );
    if (!row) throw new ApiError(404, "NOT_FOUND");
    c.get("deps").logger.info("menu.availability", { itemId: id, optionId: optionId ?? null, isAvailable, actor: c.get("user").id });
    return c.json({ item: toMenuItem(c.get("deps").config, row) });
  })

  // Busy-hour switch: pausing stops new orders immediately.
  .post("/shop/pause", async (c) => {
    const { paused } = await parseJsonBody(c, z.object({ paused: z.boolean() }));
    const repo = repoOf(c);
    const settings = await repo.updateShopSettings({ orderingPaused: paused });
    c.get("deps").logger.info("shop.pause", { paused, actor: c.get("user").id });
    return c.json({ isOpen: await repo.isShopOpen(BUSINESS_TIME_ZONE), settings });
  });
