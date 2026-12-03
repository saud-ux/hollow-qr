import { Hono } from "hono";
import { runInBackground, repoOf, type HonoEnv } from "../http/context";
import { ApiError } from "../http/errors";
import { rateLimit } from "../http/middleware";
import { loyverseSettings } from "../pos/loyverse";
import { sameSecret, syncLoyverseStock } from "../pos/loyverse-stock";

/** Calls from outside services (no user session). */
export const integrationRoutes = new Hono<HonoEnv>()
  // Loyverse «inventory_levels.update» webhook. The body is not trusted or even
  // read: any call just makes the app re-read the balances from the Loyverse API.
  .post("/integrations/loyverse/stock/:secret", rateLimit("api", "ip"), (c) => {
    const secret = c.env?.LOYVERSE_WEBHOOK_SECRET?.trim();
    const settings = loyverseSettings(c.env);
    if (!secret || !settings || !sameSecret(c.req.param("secret"), secret)) throw new ApiError(404, "NOT_FOUND");
    const repo = repoOf(c);
    runInBackground(c, syncLoyverseStock({ repo, logger: c.get("deps").logger, settings }));
    return c.json({ ok: true });
  });
