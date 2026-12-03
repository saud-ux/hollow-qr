/**
 * Loyverse stock → app. For items the till tracks («تعقب المخزون»), the app's
 * count is the till's balance minus what app orders hold that the till doesn't
 * know about yet (see apply_loyverse_stock in 20261203000000_loyverse_stock.sql).
 *
 * Runs on Loyverse's inventory webhook, after a receipt lands, every 5 minutes
 * from the cron, and from the admin «مزامنة المخزون الآن» button.
 */
import type { LoyverseStockLevel, Repository } from "../data/repository";
import type { Logger } from "../lib/logger";
import { catalogFor, LoyverseClient, LoyverseError, stockLinks, type LoyverseSettings } from "./loyverse";

export const STOCK_WEBHOOK_TYPE = "inventory_levels.update";
export const STOCK_WEBHOOK_PATH = "/api/integrations/loyverse/stock";
/** How long a completed order whose receipt isn't confirmed still holds its items. */
export const UNSENT_HOLD_MINUTES = 15;

export interface StockSyncDeps {
  repo: Pick<Repository, "listMenuItems" | "applyLoyverseStock">;
  logger: Logger;
  settings: LoyverseSettings;
  client?: LoyverseClient;
  now?: () => number;
}

export interface StockSyncResult {
  ok: boolean;
  tracked?: number;
  updated?: number;
  released?: number;
  /** Tracked in Loyverse but with no balance in this store: left as they were. */
  missing?: number;
  error?: string;
}

let inFlight: Promise<StockSyncResult> | null = null;

/** Never throws. Overlapping calls in one isolate share one run. */
export function syncLoyverseStock(deps: StockSyncDeps): Promise<StockSyncResult> {
  inFlight ??= runSync(deps).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function runSync(deps: StockSyncDeps): Promise<StockSyncResult> {
  const { repo, logger, settings } = deps;
  const client = deps.client ?? new LoyverseClient(settings.token);
  const now = deps.now ?? Date.now;
  try {
    // Fresh items every time: «تعقب المخزون» switched on a minute ago must count now.
    const [catalog, menu] = await Promise.all([catalogFor(client, settings, now(), true), repo.listMenuItems(false)]);
    const links = stockLinks(catalog, menu);
    const tracked = links.filter((l) => l.tracked && l.variantId);
    const balances = tracked.length > 0 ? await client.inventory(catalog.storeId, tracked.map((l) => l.variantId!)) : new Map<string, number>();

    const fromLoyverse = new Set(menu.filter((m) => m.stockSource === "loyverse").map((m) => m.id));
    const levels: LoyverseStockLevel[] = [];
    let missing = 0;
    for (const link of links) {
      if (link.tracked) {
        const inStock = balances.get(link.variantId!);
        if (inStock === undefined) {
          missing++;
          continue;
        }
        levels.push({ menuItemId: link.menuItemId, variantId: link.variantId, inStock, tracked: true });
      } else if (fromLoyverse.has(link.menuItemId)) {
        // Tracking was switched off in Loyverse (or the name changed): back to manual.
        levels.push({ menuItemId: link.menuItemId, variantId: null, inStock: null, tracked: false });
      }
    }

    const { updated, released } = levels.length > 0 ? await repo.applyLoyverseStock(levels, UNSENT_HOLD_MINUTES) : { updated: 0, released: 0 };
    const result = { ok: true, tracked: tracked.length, updated, released, missing };
    logger.info("loyverse.stock_synced", result);
    return result;
  } catch (err) {
    const error = err instanceof LoyverseError ? err.message : `STOCK_SYNC_FAILED: ${err instanceof Error ? err.message : "unknown"}`;
    logger.error("loyverse.stock_failed", { error });
    return { ok: false, error };
  }
}

/** The URL Loyverse calls. The secret in the path is the only check: a call just triggers a re-read. */
export function stockWebhookUrl(appUrl: string, secret: string): string {
  return `${appUrl.replace(/\/$/, "")}${STOCK_WEBHOOK_PATH}/${encodeURIComponent(secret)}`;
}

/** Registers the inventory webhook in Loyverse once. */
export async function ensureStockWebhook(
  client: LoyverseClient,
  url: string,
): Promise<{ status: "created" | "exists" }> {
  const existing = await client.webhooks();
  if (existing.some((w) => w.url === url && w.type === STOCK_WEBHOOK_TYPE)) return { status: "exists" };
  await client.createWebhook(url, STOCK_WEBHOOK_TYPE);
  return { status: "created" };
}

/** Constant-time string compare for the webhook secret. */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
