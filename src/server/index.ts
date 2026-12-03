/**
 * Cloudflare Worker entry point.
 *
 * Static assets (the React app) are served by Workers Static Assets; only
 * /api/* and /v1/* (Apple Wallet web service) reach this code — see
 * `run_worker_first` in wrangler.jsonc.
 */
import { BUSINESS_TIME_ZONE } from "../shared/constants";
import { createApp } from "./app";
import { SupabaseAuthVerifier } from "./auth/verifier";
import { loadConfig } from "./config";
import type { Repository } from "./data/repository";
import { SupabaseRepository } from "./data/supabase-repository";
import type { AppDeps } from "./http/context";
import { WorkersRateLimiter } from "./http/rate-limit";
import { createLogger } from "./lib/logger";
import { ApnsTokenSender, DisabledAppPushSender, MockAppPushSender, type AppPushSender } from "./push/app-push";
import { DisabledWebPushSender, generateVapidKeys, MockWebPushSender, VapidWebPushSender, type VapidKeys, type WebPushSender } from "./push/web-push";
import { runDailySummary } from "./push/daily-summary";
import { runScheduledBroadcasts } from "./push/scheduled-broadcasts";
import { loyverseSettings } from "./pos/loyverse";
import { syncLoyverseStock } from "./pos/loyverse-stock";
import type { Bindings, ExecutionContextLike } from "./platform";
import { DisabledPushNotifier, MockPushNotifier, MtlsApnsNotifier, type WalletPushNotifier } from "./wallet/apns";
import { WalletService, WebCryptoPassGenerator } from "./wallet/service";

const logger = createLogger();
/** Must match the cron in wrangler.jsonc. */
const EVERY_MINUTE = "* * * * *";
let warnedFor: string | null = null;

// Reuse the Supabase client across requests in the same isolate.
let cachedRepo: { key: string; repo: SupabaseRepository } | null = null;
function repositoryFor(url: string, serviceRoleKey: string): SupabaseRepository {
  const key = `${url}|${serviceRoleKey.length}|${serviceRoleKey.slice(-12)}`;
  if (cachedRepo?.key !== key) cachedRepo = { key, repo: new SupabaseRepository(url, serviceRoleKey) };
  return cachedRepo.repo;
}

// The VAPID key pair, read (or made) once per isolate.
let vapidKeys: Promise<VapidKeys> | null = null;

function loadVapidKeys(repo: Repository): Promise<VapidKeys> {
  vapidKeys ??= (async () => (await repo.getWebPushKeys()) ?? repo.saveWebPushKeys(await generateVapidKeys()))().catch((err: unknown) => {
    vapidKeys = null;
    throw err;
  });
  return vapidKeys;
}

export function buildDeps(env: Bindings): AppDeps {
  const config = loadConfig(env);
  const issuesKey = config.issues.join("|");
  if (config.issues.length > 0 && warnedFor !== issuesKey) {
    warnedFor = issuesKey;
    logger.warn("config.issues", { issues: config.issues });
  }

  const repo = config.supabaseUrl && env.SUPABASE_SERVICE_ROLE_KEY ? repositoryFor(config.supabaseUrl, env.SUPABASE_SERVICE_ROLE_KEY) : null;
  const auth = config.supabaseUrl && config.supabaseAnonKey ? new SupabaseAuthVerifier(config.supabaseUrl, config.supabaseAnonKey) : null;

  let notifier: WalletPushNotifier;
  if (config.wallet.mode !== "production") notifier = new MockPushNotifier(logger);
  else if (config.wallet.pushEnabled && env.APPLE_APNS_MTLS && config.wallet.passTypeIdentifier) {
    notifier = new MtlsApnsNotifier(env.APPLE_APNS_MTLS, config.wallet.passTypeIdentifier, logger);
  } else notifier = new DisabledPushNotifier(logger);

  let appPush: AppPushSender;
  if (config.appPush.enabled && env.APNS_AUTH_KEY && config.appPush.keyId && config.appPush.teamId) {
    appPush = new ApnsTokenSender(
      { authKey: env.APNS_AUTH_KEY, keyId: config.appPush.keyId, teamId: config.appPush.teamId, bundleId: config.appPush.bundleId },
      logger,
    );
  } else appPush = config.isProduction ? new DisabledAppPushSender() : new MockAppPushSender(logger);

  // Browsers are reached with a key pair kept in the database, so production
  // only needs the database; development and tests record instead of sending.
  let webPush: WebPushSender;
  if (!config.isProduction) webPush = new MockWebPushSender(logger);
  else if (repo) webPush = new VapidWebPushSender(() => loadVapidKeys(repo), config.appUrl, logger);
  else webPush = new DisabledWebPushSender();

  const generator =
    config.wallet.ready && config.wallet.passTypeIdentifier && config.wallet.teamIdentifier
      ? new WebCryptoPassGenerator(env, {
          passTypeIdentifier: config.wallet.passTypeIdentifier,
          teamIdentifier: config.wallet.teamIdentifier,
        })
      : null;

  return {
    config,
    repo,
    auth,
    wallet: repo ? new WalletService(config, repo, notifier, logger, generator) : null,
    appPush,
    webPush,
    rateLimiter: new WorkersRateLimiter({
      api: env.API_RATE_LIMITER,
      wallet: env.WALLET_RATE_LIMITER,
    }),
    logger,
    now: () => new Date(),
  };
}

export default {
  fetch(request: Request, env: Bindings, ctx: ExecutionContextLike): Response | Promise<Response> {
    const url = new URL(request.url);
    // Wallet may join webServiceURL and "/v1/..." with a double slash.
    if (url.pathname.includes("//")) {
      url.pathname = url.pathname.replace(/\/{2,}/g, "/");
      request = new Request(url, request);
    }
    const app = createApp(buildDeps(env));
    return app.fetch(request, env, ctx as never);
  },

  /**
   * Crons (wrangler.jsonc "triggers"): every minute, scheduled offers;
   * hourly, account deletions and the end-of-day summary for admins.
   */
  scheduled(event: { cron?: string }, env: Bindings, ctx: ExecutionContextLike): void {
    const deps = buildDeps(env);
    const { repo, appPush, webPush } = deps;
    if (!repo) return;
    if (event.cron === EVERY_MINUTE) {
      // Every 5 minutes: re-read the till's stock, in case a webhook was missed.
      const loyverse = loyverseSettings(env);
      if (loyverse && new Date().getUTCMinutes() % 5 === 0) {
        ctx.waitUntil(syncLoyverseStock({ repo, logger, settings: loyverse }));
      }
      ctx.waitUntil(
        runScheduledBroadcasts({ repo, appPush, webPush, logger }, new Date()).catch((err: unknown) => {
          logger.error("broadcast.scheduled_failed", { error: err instanceof Error ? err.message : "unknown" });
        }),
      );
      return;
    }
    ctx.waitUntil(repo.completeAccountDeletions().then(({ completed, pending }) => {
      if (completed || pending) logger.info("account.deletions", { completed, pending });
      if (pending) logger.error("account.deletions_pending", { pending });
    }).catch(() => logger.error("account.deletions_failed", {})));
    ctx.waitUntil(
      runDailySummary({ repo, appPush, webPush, logger }, new Date(), BUSINESS_TIME_ZONE).catch((err: unknown) => {
        logger.error("daily_summary.failed", { error: err instanceof Error ? err.message : "unknown" });
      }),
    );
  },
};
