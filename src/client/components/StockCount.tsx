import { useEffect, useRef, useState } from "react";
import { MAX_STOCK, type MenuItem } from "../../shared/ordering";
import { apiPost, errorText } from "../lib/api";
import { useAuth } from "../lib/auth";

/** «قبل ٣ د»: how long ago the till's count was read. */
function syncedAgo(iso: string | null): string {
  if (!iso) return "لم يُقرأ بعد";
  const minutes = Math.max(Math.round((Date.now() - new Date(iso).getTime()) / 60000), 0);
  if (minutes < 1) return "الحين";
  if (minutes < 60) return `قبل ${minutes} د`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `قبل ${hours} س` : `قبل ${Math.round(hours / 24)} يوم`;
}

/** «الكاشير: 8»: the till's own balance, rounded for display. */
function tillText(item: MenuItem): string {
  return item.tillInStock === null ? "—" : String(Math.round(item.tillInStock * 100) / 100);
}

/** Western digits only, from what was typed (Arabic-Indic digits included). */
const digitsOnly = (raw: string) => raw.replace(/[^\d٠-٩]/g, "").replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));

/**
 * The till's count (Loyverse): shown, not edited by staff. The admin can take
 * it over by hand («تعديل يدوي») when the link reads the wrong number.
 */
function TillCount({ item, isAdmin, onSaved }: { item: MenuItem; isAdmin: boolean; onSaved: (item: MenuItem) => void }) {
  const value = item.stockQuantity ?? 0;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function override() {
    const n = Number(draft);
    if (draft === "" || !Number.isInteger(n) || n < 0 || n > MAX_STOCK) {
      setError(`اكتب رقم من 0 إلى ${MAX_STOCK}`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { item: saved } = await apiPost<{ item: MenuItem }>(`/api/admin/menu/${item.id}/stock-override`, { quantity: n });
      onSaved(saved);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <div className="stock-count">
        <input
          className="stock-count__input"
          inputMode="numeric"
          value={draft}
          onChange={(e) => setDraft(digitsOnly(e.target.value))}
          onKeyDown={(e) => e.key === "Enter" && void override()}
          placeholder="الكمية"
          aria-label={`كمية ${item.nameAr} اليدوية`}
          autoFocus
        />
        <button type="button" className="btn btn--small btn--primary" disabled={busy} onClick={() => void override()}>
          {busy ? "…" : "حفظ"}
        </button>
        <button type="button" className="btn btn--small btn--ghost" disabled={busy} onClick={() => setEditing(false)}>
          إلغاء
        </button>
        <small className="muted">الكاشير يقول: {tillText(item)}. بعد الحفظ ما تتغيّر الكمية من الكاشير لين ترجّعها له.</small>
        {error && <small className="field__error">{error}</small>}
      </div>
    );
  }

  return (
    <div className="stock-count stock-count--till" title="العدد يجي من الكاشير ويتعدّل من Loyverse">
      <span className={`stock-count__value ${value === 0 ? "is-out" : ""}`} aria-label={`كمية ${item.nameAr}`}>
        {value}
      </span>
      {value === 0 && <span className="badge badge--danger">نفد</span>}
      <span className="badge badge--muted">من الكاشير</span>
      <small className="muted">{syncedAgo(item.stockSyncedAt)}</small>
      {isAdmin && (
        <button
          type="button"
          className="link-btn stock-count__stop"
          onClick={() => {
            setDraft(String(item.tillInStock === null ? value : Math.max(Math.floor(item.tillInStock), 0)));
            setError(null);
            setEditing(true);
          }}
        >
          تعديل يدوي
        </button>
      )}
    </div>
  );
}

/**
 * How many of an item are left (staff and admin). Orders take from it the
 * moment they are placed; at 0 the item is sold out until more is added.
 * No count set = not counted (unlimited); only the "set amount" button shows.
 */
export function StockCount({ item, onSaved }: { item: MenuItem; onSaved: (item: MenuItem) => void }) {
  const isAdmin = useAuth().me?.user.role === "admin";
  if (item.stockSource === "loyverse") return <TillCount item={item} isAdmin={isAdmin} onSaved={onSaved} />;
  // Keyed by source so a count handed back to the till starts fresh.
  return <ManualCount key={item.stockSource} item={item} isAdmin={isAdmin} onSaved={onSaved} />;
}

function ManualCount({ item, isAdmin, onSaved }: { item: MenuItem; isAdmin: boolean; onSaved: (item: MenuItem) => void }) {
  const overridden = item.stockSource === "override";
  const [value, setValue] = useState<number | null>(item.stockQuantity);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const [returning, setReturning] = useState(false);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  // «رجّعه للكاشير»: the count follows Loyverse again (read right away).
  async function backToTill() {
    window.clearTimeout(timer.current);
    setReturning(true);
    setError(null);
    try {
      const r = await apiPost<{ item: MenuItem; syncError?: string }>(`/api/admin/menu/${item.id}/stock-override`, { quantity: null });
      onSaved(r.item);
      if (r.syncError) setError("رجع للكاشير، بس ما قدرنا نقرأ الكاشير الحين. بيتحدّث بالمزامنة الجاية.");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setReturning(false);
    }
  }

  async function save(quantity: number | null) {
    setError(null);
    try {
      const { item: saved } = await apiPost<{ item: MenuItem }>(`/api/staff/menu/${item.id}/stock`, { quantity });
      onSaved(saved);
    } catch (e) {
      setError(errorText(e));
      setValue(item.stockQuantity);
    }
  }

  // Taps on − / + are gathered and sent once the count settles.
  function bump(next: number) {
    const q = Math.min(Math.max(next, 0), MAX_STOCK);
    setValue(q);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void save(q), 500);
  }

  function commitDraft() {
    const n = Number(draft);
    if (!Number.isInteger(n) || n < 0 || n > MAX_STOCK) {
      setError(`اكتب رقم من 0 إلى ${MAX_STOCK}`);
      return;
    }
    setEditing(false);
    setValue(n);
    void save(n);
  }

  if (editing) {
    return (
      <div className="stock-count">
        <input
          className="stock-count__input"
          inputMode="numeric"
          value={draft}
          onChange={(e) => setDraft(digitsOnly(e.target.value))}
          onKeyDown={(e) => e.key === "Enter" && commitDraft()}
          placeholder="الكمية"
          aria-label={`كمية ${item.nameAr}`}
          autoFocus
        />
        <button type="button" className="btn btn--small btn--primary" onClick={commitDraft}>
          حفظ
        </button>
        <button type="button" className="btn btn--small btn--ghost" onClick={() => setEditing(false)}>
          إلغاء
        </button>
        {error && <small className="field__error">{error}</small>}
      </div>
    );
  }

  if (value === null) {
    return (
      <div className="stock-count">
        <button
          type="button"
          className="btn btn--small btn--ghost"
          onClick={() => {
            setDraft("");
            setEditing(true);
          }}
        >
          حدّد الكمية
        </button>
        {error && <small className="field__error">{error}</small>}
      </div>
    );
  }

  return (
    <div className="stock-count">
      <div className="stepper stock-count__stepper" role="group" aria-label={`كمية ${item.nameAr}`}>
        <button type="button" className="stepper__btn" onClick={() => bump(value + 1)} aria-label="زيادة">
          +
        </button>
        <button
          type="button"
          className={`stepper__value stock-count__value ${value === 0 ? "is-out" : ""}`}
          onClick={() => {
            setDraft(String(value));
            setEditing(true);
          }}
          aria-label="اكتب الكمية"
        >
          {value}
        </button>
        <button type="button" className="stepper__btn" onClick={() => bump(value - 1)} disabled={value === 0} aria-label="إنقاص">
          −
        </button>
      </div>
      {value === 0 && <span className="badge badge--danger">نفد</span>}
      {overridden && (
        <span className="badge badge--muted" title="الكمية معدّلة يدوي، والمزامنة مع الكاشير موقوفة لهذا الصنف">
          يدوي · الكاشير: {tillText(item)}
        </span>
      )}
      {!overridden && (
        <button
          type="button"
          className="link-btn stock-count__stop"
          onClick={() => {
            window.clearTimeout(timer.current);
            setValue(null);
            void save(null);
          }}
        >
          إيقاف العدّ
        </button>
      )}
      {overridden && isAdmin && (
        <button type="button" className="link-btn stock-count__stop" disabled={returning} onClick={() => void backToTill()}>
          {returning ? "جارٍ الإرجاع…" : "رجّعه للكاشير"}
        </button>
      )}
      {error && <small className="field__error">{error}</small>}
    </div>
  );
}
