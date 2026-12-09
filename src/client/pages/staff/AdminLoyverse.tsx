import { useState } from "react";
import { Alert } from "../../components/Field";
import { apiGet, apiPost, errorText } from "../../lib/api";

interface CheckResult {
  enabled: boolean;
  ok?: boolean;
  error?: string;
  fallbackItemFound?: boolean;
  fallbackItemName?: string;
  deliveryItemFound?: boolean;
  unmatchedCount?: number;
  webhookSecretSet?: boolean;
  items?: {
    id: string;
    name: string;
    matched: boolean;
    stockTracked: boolean;
    stockFromTill: boolean;
    stockOverride?: boolean;
    tillInStock: number | null;
    appStock: number | null;
    options: { name: string; ownVariant: boolean }[];
  }[];
}

interface SyncResult {
  ok: boolean;
  tracked?: number;
  updated?: number;
  released?: number;
  missing?: number;
  error?: string;
}

const ERRORS: Record<string, string> = {
  LOYVERSE_PAYMENT_TYPE_MISSING: "ما لقيت نوع الدفع «تطبيق» في Loyverse. أضفه من الإعدادات ← أنواع الدفع.",
  LOYVERSE_WALLET_PAYMENT_TYPE_MISSING: "ما لقيت نوع الدفع الخاص برصيد التطبيق في Loyverse.",
  LOYVERSE_NO_STORE: "حساب Loyverse ما فيه أي متجر.",
  LOYVERSE_SET_STORE_ID: "عندك أكثر من متجر في Loyverse: لازم نحدد المتجر (LOYVERSE_STORE_ID).",
  LOYVERSE_UNREACHABLE: "ما قدرنا نتصل بـ Loyverse. جرّب بعد شوي.",
  LOYVERSE_HTTP_401: "رمز الوصول غير صحيح أو محذوف. أنشئ رمز جديد من Loyverse.",
  LOYVERSE_BAD_INVENTORY: "رد Loyverse على المخزون جاء بشكل غير متوقع، فما غيّرنا أي رقم.",
  LOYVERSE_WEBHOOK_SECRET_MISSING: "أضف السر LOYVERSE_WEBHOOK_SECRET في Cloudflare أول، وبعدها اضغط الزر مرة ثانية.",
  LOYVERSE_WEBHOOK_NEEDS_HTTPS: "التحديث الفوري يشتغل على رابط الموقع الحقيقي (https) فقط.",
};

const errorOf = (raw: string | undefined) => ERRORS[raw?.split(":")[0] ?? ""] ?? "خطأ من Loyverse.";

/** Stock lines: till balance vs what the app sells from. */
function stockText(item: NonNullable<CheckResult["items"]>[number]): string {
  if (item.stockOverride) {
    const till = item.tillInStock === null ? "—" : String(Math.round(item.tillInStock * 100) / 100);
    return `معدّل يدوي: ${item.appStock ?? 0} — الكاشير يقول: ${till} (المزامنة موقوفة لهذا الصنف)`;
  }
  if (item.stockFromTill) {
    const till = item.tillInStock === null ? "—" : String(Math.round(item.tillInStock * 100) / 100);
    return `المخزون من الكاشير: ${till} — المتاح بالتطبيق: ${item.appStock ?? 0}`;
  }
  return item.stockTracked ? "مخزونه متتبَّع في الكاشير، يتحدّث بعد المزامنة" : "";
}

/** «مزامنة المخزون الآن» and «تفعيل التحديث الفوري». */
function StockActions({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState<"sync" | "hook" | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "error" | "warning"; text: string } | null>(null);

  async function sync() {
    setBusy("sync");
    setMessage(null);
    try {
      const r = await apiPost<SyncResult>("/api/admin/loyverse/stock-sync", {});
      if (!r.ok) setMessage({ tone: "error", text: errorOf(r.error) });
      else {
        const missing = r.missing ? ` و${r.missing} صنف ما له رصيد في المتجر، فتركناه كما هو.` : "";
        setMessage({ tone: r.missing ? "warning" : "success", text: `تمت المزامنة: ${r.updated ?? 0} صنف عدده من الكاشير.${missing}` });
        onDone();
      }
    } catch (e) {
      setMessage({ tone: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  async function hook() {
    setBusy("hook");
    setMessage(null);
    try {
      const r = await apiPost<{ ok: boolean; status?: "created" | "exists"; error?: string }>("/api/admin/loyverse/webhook", {});
      if (!r.ok) setMessage({ tone: "error", text: errorOf(r.error) });
      else setMessage({ tone: "success", text: r.status === "created" ? "تفعّل التحديث الفوري: أي تغيير في مخزون الكاشير يوصل التطبيق خلال ثواني." : "التحديث الفوري مفعّل من قبل." });
    } catch (e) {
      setMessage({ tone: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="loyverse-stock">
      <h3>المخزون من الكاشير</h3>
      <p className="muted small">
        الأصناف اللي مفعّل لها «تعقب المخزون» في Loyverse: عددها يجي من الكاشير. التطبيق يحجز طلباته المفتوحة من العدد، ويتحدّث كل ٥ دقائق وفورًا بعد تفعيل التحديث الفوري. إذا الرقم غلط، اضغط «تعديل يدوي» على الصنف في صفحة المخزون وحط العدد بنفسك؛ يبقى يدوي لين تضغط «رجّعه للكاشير».
      </p>
      <div className="row">
        <button type="button" className="btn btn--secondary" disabled={busy !== null} onClick={() => void sync()}>
          {busy === "sync" ? "جارٍ المزامنة…" : "مزامنة المخزون الآن"}
        </button>
        <button type="button" className="btn btn--secondary" disabled={busy !== null} onClick={() => void hook()}>
          {busy === "hook" ? "جارٍ التفعيل…" : "تفعيل التحديث الفوري"}
        </button>
      </div>
      {message && <Alert tone={message.tone}>{message.text}</Alert>}
    </div>
  );
}

/** ربط الكاشير: shows whether completed orders can go to Loyverse, and which menu items match. */
export function LoyversePanel() {
  const [result, setResult] = useState<CheckResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    setBusy(true);
    setError(null);
    try {
      setResult(await apiGet<CheckResult>("/api/admin/loyverse/check"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>ربط الكاشير (Loyverse)</h2>
      <p className="muted">
        لما تضغط «مكتمل» على الطلب، يروح للكاشير كإيصال بنوع الدفع «تطبيق». لا تدخل طلبات التطبيق يدوي في الكاشير عشان ما تنحسب مرتين.
      </p>
      <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => void check()}>
        {busy ? "جارٍ الفحص…" : "فحص الربط"}
      </button>
      {error && <Alert tone="error">{error}</Alert>}
      {result && !result.enabled && <Alert tone="error">الربط مو مفعّل: رمز الوصول LOYVERSE_ACCESS_TOKEN مو مضاف في Cloudflare.</Alert>}
      {result?.enabled && result.ok === false && (
        <Alert tone="error">
          {errorOf(result.error)}
          <br />
          <span className="muted small" dir="ltr">
            {result.error}
          </span>
        </Alert>
      )}
      {result?.ok && (
        <>
          {result.unmatchedCount === 0 ? (
            <Alert tone="success">الربط شغّال، وكل أصناف المنيو لها مقابل في Loyverse.</Alert>
          ) : (
            <Alert tone={result.fallbackItemFound ? "warning" : "error"}>
              {result.unmatchedCount} صنف ما له نفس الاسم في Loyverse.{" "}
              {result.fallbackItemFound
                ? `بتنسجل تحت «${result.fallbackItemName}» واسمها في الملاحظة.`
                : `أنشئ صنف «${result.fallbackItemName}» بسعر متغيّر في Loyverse، أو وحّد الأسماء، وإلا الطلب ما يوصل.`}
            </Alert>
          )}
          {!result.fallbackItemFound && !result.deliveryItemFound && result.unmatchedCount === 0 && (
            <p className="muted small">رسوم التوصيل تحتاج صنف «{result.fallbackItemName}» بسعر متغيّر في Loyverse.</p>
          )}
          <ul>
            {result.items?.map((item) => (
              <li key={item.name}>
                {item.matched ? "✅" : "⚠️"} {item.name}
                {item.matched && item.options.length > 0 && (
                  <span className="muted small">
                    {" "}— {item.options.map((o) => `${o.name}${o.ownVariant ? "" : " (في الملاحظة)"}`).join("، ")}
                  </span>
                )}
                {stockText(item) && <div className="muted small">{stockText(item)}</div>}
              </li>
            ))}
          </ul>
          <StockActions onDone={() => void check()} />
        </>
      )}
    </section>
  );
}
