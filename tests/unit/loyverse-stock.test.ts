import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LoyverseStockLevel, MenuItemRow } from "../../src/server/data/repository";
import { silentLogger } from "../../src/server/lib/logger";
import { LoyverseClient, loyverseSettings, nameKey, resetLoyverseCache, stockLinks, type LoyverseItem } from "../../src/server/pos/loyverse";
import { ensureStockWebhook, sameSecret, stockWebhookUrl, syncLoyverseStock } from "../../src/server/pos/loyverse-stock";

const items: LoyverseItem[] = [
  { id: "i1", item_name: "وافل بيكان", track_stock: true, variants: [{ variant_id: "v-waffle" }] },
  { id: "i2", item_name: "لاتيه", track_stock: false, variants: [{ variant_id: "v-latte" }] },
  { id: "i3", item_name: "كوكيز الشوكولاته", track_stock: true, variants: [{ variant_id: "v-cookie" }] },
  { id: "i4", item_name: "في ستين", track_stock: true, variants: [{ variant_id: "v-eth", option1_value: "إثيوبي" }, { variant_id: "v-bra", option1_value: "برازيلي" }] },
  { id: "i5", item_name: "كيك", track_stock: true, variants: [{ variant_id: "v-cake" }] },
  {
    id: "i6",
    item_name: "وافل",
    track_stock: true,
    variants: [{ variant_id: "v-w-tamr", option1_value: "وافل تمر" }, { variant_id: "v-w-pecan", option1_value: "وافل بيكان" }],
  },
  { id: "i7", item_name: "كرواسون", track_stock: true, variants: [{ variant_id: "v-c-1", option1_value: "صغير" }, { variant_id: "v-c-2", option1_value: "كبير" }] },
  { id: "i8", item_name: "تشيز كيك", track_stock: true, variants: [{ variant_id: "v-ch-lotus", option1_value: "لوتس" }, { variant_id: "v-ch-berry", option1_value: "توت" }] },
];

function menuRow(id: string, nameAr: string, extra: Partial<MenuItemRow> = {}): MenuItemRow {
  return {
    id, nameAr, nameEn: null, descriptionAr: null, descriptionEn: null, category: "dessert", priceHalalas: 1000,
    imagePath: null, isAvailable: true, isArchived: false, sortOrder: 0, optionLabel: null, optionLabelEn: null,
    options: [], calories: null, isBestSeller: false, stockQuantity: null, stockSource: "manual",
    loyverseInStock: null, loyverseSyncedAt: null, ...extra,
  };
}

const option = (id: string, nameAr: string) => ({ id, nameAr, nameEn: null, noteAr: null, noteEn: null, isAvailable: true });

/** A fake Loyverse API: answers by path. */
function fakeTransport(handlers: Record<string, (url: URL, init?: RequestInit) => unknown>) {
  const calls: string[] = [];
  const transport = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    calls.push(`${init?.method ?? "GET"} ${url.pathname}${url.search}`);
    const key = Object.keys(handlers).find((k) => url.pathname.endsWith(k));
    if (!key) return Promise.resolve(new Response("not found", { status: 404 }));
    return Promise.resolve(new Response(JSON.stringify(handlers[key]!(url, init)), { status: 200 }));
  }) as typeof fetch;
  return { transport, calls };
}

const baseApi = {
  "/stores": () => ({ stores: [{ id: "store-1", name: "HOLLOW" }] }),
  "/payment_types": () => ({ payment_types: [{ id: "pt", name: "تطبيق" }] }),
  "/items": () => ({ items }),
};

describe("stockLinks", () => {
  const catalog = { byName: new Map(items.map((i) => [nameKey(i.item_name), i])) };

  it("links tracked single-variant items by Arabic-tolerant name", () => {
    const links = stockLinks(catalog, [
      menuRow("waffle", "وافل بيكان"),
      menuRow("cookie", "كوكيز الشوكولاتة"), // ة vs ه
      menuRow("latte", "لاتيه"), // tracking off in Loyverse
      menuRow("v60", "في ستين", { options: [option("eth", "إثيوبي")] }), // options: phase 2
      menuRow("tea", "شاي"), // not in Loyverse
      menuRow("old", "كيك", { isArchived: true }),
    ]);
    expect(links).toEqual([
      { menuItemId: "waffle", variantId: "v-waffle", tracked: true },
      { menuItemId: "cookie", variantId: "v-cookie", tracked: true },
      { menuItemId: "latte", variantId: null, tracked: false },
      { menuItemId: "v60", variantId: null, tracked: false },
      { menuItemId: "tea", variantId: null, tracked: false },
    ]);
  });
});

describe("stockLinks with several variants", () => {
  it("links the variant named like the app item, and nothing when it is unclear", () => {
    const byName = new Map(items.map((i) => [nameKey(i.item_name), i]));
    // The app item matches the Loyverse item by name, its variant by value.
    byName.set(nameKey("وافل بيكان"), items.find((i) => i.id === "i6")!);
    byName.set(nameKey("كرواسون زبدة"), items.find((i) => i.id === "i7")!);
    byName.set(nameKey("تشيز كيك لوتس"), items.find((i) => i.id === "i8")!);
    expect(
      stockLinks({ byName }, [menuRow("pecan", "وافل بيكان"), menuRow("croissant", "كرواسون زبدة"), menuRow("lotus", "تشيز كيك لوتس")]),
    ).toEqual([
      { menuItemId: "pecan", variantId: "v-w-pecan", tracked: true },
      { menuItemId: "croissant", variantId: null, tracked: false }, // «صغير» / «كبير»: can't tell
      { menuItemId: "lotus", variantId: "v-ch-lotus", tracked: true }, // a whole word of the name
    ]);
  });
});

describe("LoyverseClient.inventory", () => {
  it("pages, keeps only the shop's store and adds up variants", async () => {
    const { transport, calls } = fakeTransport({
      "/inventory": (url) =>
        url.searchParams.get("cursor")
          ? { inventory_levels: [{ variant_id: "v-cookie", store_id: "store-1", in_stock: 2.5 }] }
          : {
              inventory_levels: [
                { variant_id: "v-waffle", store_id: "store-1", in_stock: 7 },
                { variant_id: "v-waffle", store_id: "store-2", in_stock: 100 },
              ],
              cursor: "next",
            },
    });
    const levels = await new LoyverseClient("t", transport).inventory("store-1", ["v-waffle", "v-cookie"]);
    expect([...levels]).toEqual([["v-waffle", 7], ["v-cookie", 2.5]]);
    expect(calls[0]).toContain("store_ids=store-1");
    expect(calls[0]).toContain("variant_ids=v-waffle,v-cookie");
  });

  it("refuses an answer without inventory_levels instead of zeroing the menu", async () => {
    const { transport } = fakeTransport({ "/inventory": () => ({ levels: [] }) });
    await expect(new LoyverseClient("t", transport).inventory("store-1", ["v"])).rejects.toThrow("LOYVERSE_BAD_INVENTORY");
  });
});

describe("syncLoyverseStock", () => {
  beforeEach(() => resetLoyverseCache());
  const settings = loyverseSettings({ LOYVERSE_ACCESS_TOKEN: "t" })!;

  function fakeRepo(menu: MenuItemRow[]) {
    const applied: LoyverseStockLevel[][] = [];
    return {
      applied,
      repo: {
        listMenuItems: () => Promise.resolve(menu),
        applyLoyverseStock: (levels: LoyverseStockLevel[]) => {
          applied.push(levels);
          return Promise.resolve({ updated: levels.filter((l) => l.tracked).length, released: levels.filter((l) => !l.tracked).length });
        },
      },
    };
  }

  it("sends tracked balances, skips missing ones and releases items no longer tracked", async () => {
    const { transport } = fakeTransport({
      ...baseApi,
      "/inventory": () => ({ inventory_levels: [{ variant_id: "v-waffle", store_id: "store-1", in_stock: 4 }] }),
    });
    const { repo, applied } = fakeRepo([
      menuRow("waffle", "وافل بيكان"),
      menuRow("cookie", "كوكيز الشوكولاتة"), // tracked but no level: left alone
      menuRow("latte", "لاتيه", { stockSource: "loyverse" }), // tracking switched off
      menuRow("tea", "شاي"), // manual, untouched
    ]);
    const result = await syncLoyverseStock({ repo, logger: silentLogger, settings, client: new LoyverseClient("t", transport) });
    expect(result).toEqual({ ok: true, tracked: 2, updated: 1, released: 1, missing: 1 });
    expect(applied).toEqual([
      [
        { menuItemId: "waffle", variantId: "v-waffle", inStock: 4, tracked: true },
        { menuItemId: "latte", variantId: null, inStock: null, tracked: false },
      ],
    ]);
  });

  it("never throws, and changes nothing when Loyverse fails", async () => {
    const { transport } = fakeTransport({ ...baseApi, "/inventory": () => ({}) });
    const { repo, applied } = fakeRepo([menuRow("waffle", "وافل بيكان")]);
    const result = await syncLoyverseStock({ repo, logger: silentLogger, settings, client: new LoyverseClient("t", transport) });
    expect(result).toEqual({ ok: false, error: "LOYVERSE_BAD_INVENTORY" });
    expect(applied).toEqual([]);
  });

  it("sees «تعقب المخزون» switched on right away (no stale item list)", async () => {
    let tracking = false;
    const { transport } = fakeTransport({
      ...baseApi,
      "/items": () => ({ items: [{ id: "i1", item_name: "وافل بيكان", track_stock: tracking, variants: [{ variant_id: "v-waffle" }] }] }),
      "/inventory": () => ({ inventory_levels: [{ variant_id: "v-waffle", store_id: "store-1", in_stock: 6 }] }),
    });
    const { repo, applied } = fakeRepo([menuRow("waffle", "وافل بيكان")]);
    const deps = { repo, logger: silentLogger, settings, client: new LoyverseClient("t", transport) };
    expect(await syncLoyverseStock(deps)).toMatchObject({ ok: true, tracked: 0 });
    tracking = true;
    expect(await syncLoyverseStock(deps)).toMatchObject({ ok: true, tracked: 1, updated: 1 });
    expect(applied.at(-1)).toEqual([{ menuItemId: "waffle", variantId: "v-waffle", inStock: 6, tracked: true }]);
  });

  it("shares one run between overlapping calls", async () => {
    const { transport, calls } = fakeTransport({
      ...baseApi,
      "/inventory": () => ({ inventory_levels: [{ variant_id: "v-waffle", store_id: "store-1", in_stock: 1 }] }),
    });
    const { repo } = fakeRepo([menuRow("waffle", "وافل بيكان")]);
    const deps = { repo, logger: silentLogger, settings, client: new LoyverseClient("t", transport) };
    await Promise.all([syncLoyverseStock(deps), syncLoyverseStock(deps)]);
    expect(calls.filter((c) => c.includes("/inventory"))).toHaveLength(1);
  });
});

describe("stock webhook", () => {
  it("is registered once", async () => {
    const created = vi.fn();
    let hooks: { id: string; url: string; type: string }[] = [];
    const { transport } = fakeTransport({
      "/webhooks": (_url, init) => {
        if (init?.method === "POST") {
          const body = JSON.parse(init.body as string) as { url: string; type: string; status: string };
          created(body);
          hooks = [{ id: "w1", url: body.url, type: body.type }];
          return hooks[0];
        }
        return { webhooks: hooks };
      },
    });
    const client = new LoyverseClient("t", transport);
    const url = stockWebhookUrl("https://shop.example/", "abc");
    expect(url).toBe("https://shop.example/api/integrations/loyverse/stock/abc");
    expect(await ensureStockWebhook(client, url)).toEqual({ status: "created" });
    expect(await ensureStockWebhook(client, url)).toEqual({ status: "exists" });
    expect(created).toHaveBeenCalledOnce();
    expect(created).toHaveBeenCalledWith({ url, type: "inventory_levels.update", status: "ENABLED" });
  });

  it("compares secrets exactly", () => {
    expect(sameSecret("abc", "abc")).toBe(true);
    expect(sameSecret("abc", "abd")).toBe(false);
    expect(sameSecret("abc", "abcd")).toBe(false);
    expect(sameSecret("", "a")).toBe(false);
  });
});
