/** Online ordering contracts and helpers shared by the Worker and the web app. */
import type { CarDetails } from "./cars";

/** The menu's sections, in the order they are shown. Only drinks earn loyalty cups. */
export const MENU_CATEGORIES = ["drink", "dessert", "box"] as const;
export type MenuCategory = (typeof MENU_CATEGORIES)[number];
export type OrderStatus = "new" | "preparing" | "ready" | "out_for_delivery" | "completed" | "cancelled";
export type FulfillmentType = "pickup" | "curbside" | "delivery";

export const MENU_IMAGE_BUCKET = "menu-images";
export const MENU_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const MAX_ORDER_LINES = 30;
export const MAX_LINE_QUANTITY = 20;

/** One choice on an item, e.g. a coffee origin. Same price as the item. */
/** "override": the till tracks it, but the admin set the count by hand and the sync leaves it alone. */
export type StockSource = "manual" | "loyverse" | "override";

export interface MenuOption {
  id: string;
  nameAr: string;
  /** English name; the Arabic one is shown when empty. */
  nameEn: string | null;
  /** Short tasting note shown under the name. */
  noteAr: string | null;
  noteEn: string | null;
  isAvailable: boolean;
}

export interface MenuItem {
  id: string;
  nameAr: string;
  nameEn: string | null;
  descriptionAr: string | null;
  descriptionEn: string | null;
  category: MenuCategory;
  priceHalalas: number;
  imageUrl: string | null;
  isAvailable: boolean;
  isArchived: boolean;
  sortOrder: number;
  /** Heading for the choice, e.g. "المحصول" / "origin". */
  optionLabel: string | null;
  optionLabelEn: string | null;
  /** Empty when the item has no choice. */
  options: MenuOption[];
  /** Kcal per serving, shown on the menu. */
  calories: number | null;
  /** Picked by the owner: listed under «الأفضل مبيعًا» and badged in its category. */
  isBestSeller: boolean;
  /**
   * How many are left (null: not counted). Staff and admins get the exact
   * count; customers only when LOW_STOCK or fewer are left.
   */
  stockQuantity: number | null;
  /** "loyverse": the count comes from the till and is changed there, not in the app. */
  stockSource: StockSource;
  /** When the count was last read from the till (staff screens). */
  stockSyncedAt: string | null;
  /** The till's own balance (staff screens; null for customers): shown next to a count set by hand. */
  tillInStock: number | null;
  /** While a discount covers the item (customer menu only): its percentage and the price after it. */
  discountPercent: number | null;
  salePriceHalalas: number | null;
}

/** What the customer pays for one now: the discounted price while a discount covers the item. */
export function priceOf(item: Pick<MenuItem, "priceHalalas" | "salePriceHalalas">): number {
  return item.salePriceHalalas ?? item.priceHalalas;
}

export const MAX_DISCOUNT_PERCENT = 90;

/** The owner's discount: one percentage off the whole menu or chosen items. */
export interface Discount {
  percent: number;
  scope: "all" | "items";
  /** The chosen items when scope is "items". */
  itemIds: string[];
  /** It switches itself off at this time (null: until switched off by hand). */
  endsAt: string | null;
  startedAt: string | null;
}

/** On now: set, and not past its end time. */
export function isDiscountLive(d: Discount | null, now: number): d is Discount {
  return d !== null && (d.endsAt === null || new Date(d.endsAt).getTime() > now);
}

/** Price after `percent` off, to the halala (the order SQL rounds the same way). */
export function discountedPrice(priceHalalas: number, percent: number): number {
  return Math.round((priceHalalas * (100 - percent)) / 100);
}

/** At or below this many left, customers see «باقي 2 فقط». */
export const LOW_STOCK = 3;
export const MAX_STOCK = 9999;

export const MAX_MENU_OPTIONS = 12;

/** The customer can order it: the item is on, and if it has options at least one is in stock. */
export function isOrderable(item: Pick<MenuItem, "isAvailable" | "options" | "stockQuantity">): boolean {
  return item.isAvailable && item.stockQuantity !== 0 && (item.options.length === 0 || item.options.some((o) => o.isAvailable));
}

export interface DayHours {
  closed: boolean;
  /** "HH:MM" (24h, Asia/Riyadh). A close time <= open time runs past midnight. */
  open: string;
  close: string;
}

export interface ShopSettings {
  orderingPaused: boolean;
  pickupEnabled: boolean;
  curbsideEnabled: boolean;
  deliveryEnabled: boolean;
  deliveryFeeHalalas: number;
  deliveryMinOrderHalalas: number;
  /** Seven entries, index 0 = Sunday. */
  weeklyHours: DayHours[];
}

export interface MenuResponse {
  items: MenuItem[];
  shop: { isOpen: boolean; settings: ShopSettings };
}

export interface OrderLine {
  menuItemId: string;
  nameAr: string;
  category: MenuCategory;
  /** What the customer paid for one (after any discount). */
  unitPriceHalalas: number;
  /** The menu price before the discount (null: no discount on this line). */
  listPriceHalalas: number | null;
  quantity: number;
  note: string | null;
  /** The chosen option, e.g. "إثيوبي". */
  optionId: string | null;
  optionNameAr: string | null;
}

export interface LoyaltyResult {
  redeem: string | null;
  cupsAdded: number;
  cupsNotAdded: number;
  skipped: boolean;
}

export interface Order {
  id: string;
  orderNumber: number;
  customerName: string;
  customerPhone: string;
  memberId: string | null;
  fulfillment: FulfillmentType;
  carDescription: string | null;
  deliveryAddress: string | null;
  deliveryLat: number | null;
  deliveryLng: number | null;
  note: string | null;
  subtotalHalalas: number;
  deliveryFeeHalalas: number;
  discountHalalas: number;
  totalHalalas: number;
  /** Amount already taken from in-app credit, not a discount. */
  walletHalalas?: number;
  giftCups?: number;
  giftHalalas?: number;
  couponHalalas?: number;
  paymentMethod: "on_pickup";
  useReward: boolean;
  status: OrderStatus;
  cancelReason: string | null;
  cancelledBy: "customer" | "staff" | null;
  customerArrivedAt: string | null;
  acceptedAt: string | null;
  readyAt: string | null;
  outForDeliveryAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  loyaltyResult: LoyaltyResult | null;
  createdAt: string;
  items: OrderLine[];
  /** 1–5 stars, set by the customer once the order is completed. */
  rating: number | null;
  ratingComment: string | null;
  ratedAt: string | null;
  /** The discount the order was placed under, and how much it saved. */
  promoPercent: number | null;
  promoSavingsHalalas: number;
}

/** What is left to pay at pickup or delivery once the in-app balance is taken off. */
export function amountDue(order: Pick<Order, "totalHalalas" | "walletHalalas">): number {
  return Math.max(order.totalHalalas - (order.walletHalalas ?? 0), 0);
}

/** What the free drink took off: the order's discount less gift cups and the coupon. */
export function rewardDiscount(order: Pick<Order, "discountHalalas" | "giftHalalas" | "couponHalalas">): number {
  return Math.max(order.discountHalalas - (order.giftHalalas ?? 0) - (order.couponHalalas ?? 0), 0);
}

export const MAX_RATING_COMMENT = 300;

export interface RatingOverview {
  count: number;
  average: number | null;
  items: { orderNumber: number; customerName: string; rating: number; comment: string | null; ratedAt: string }[];
}

/**
 * The steps the customer sees, in order (cancelled is outside the flow).
 * Delivery has no "ready" step of its own: the customer goes from preparing
 * straight to out for delivery.
 */
export function orderFlow(fulfillment: FulfillmentType): OrderStatus[] {
  return fulfillment === "delivery" ? ["new", "preparing", "out_for_delivery", "completed"] : ["new", "preparing", "ready", "completed"];
}

/** Where an order is in its customer flow; -1 when cancelled. A delivery waiting for the driver still shows as preparing. */
export function flowStep(order: Pick<Order, "status" | "fulfillment">): number {
  const status = order.fulfillment === "delivery" && order.status === "ready" ? "preparing" : order.status;
  return orderFlow(order.fulfillment).indexOf(status);
}

/** A status in the customer's words (staff screens use STATUS_LABELS_*). */
export function customerStatusLabel(order: Pick<Order, "status" | "fulfillment">, lang: "ar" | "en"): string {
  const en = lang === "en";
  switch (order.status) {
    case "new":
      return en ? "Order received" : "استلمنا طلبك";
    case "preparing":
      return en ? "Preparing" : "قيد التحضير";
    case "ready":
      if (order.fulfillment === "delivery") return en ? "Preparing" : "قيد التحضير";
      if (order.fulfillment === "curbside") return en ? "Ready, we'll bring it out" : "جاهز، نطلعه لك";
      return en ? "Ready for pickup" : "جاهز للاستلام";
    case "out_for_delivery":
      return en ? "Out for delivery" : "خرج للتوصيل";
    case "completed":
      return order.fulfillment === "delivery" ? (en ? "Delivered" : "تم التوصيل") : en ? "Picked up" : "تم الاستلام";
    case "cancelled":
      return en ? "Cancelled" : "ملغي";
  }
}

/** What the iOS home-screen widget shows; the widget refreshes it with its own token. */
export interface WidgetData {
  card: { name: string; stamps: number; max: number; reward: boolean; active: boolean; qr: string } | null;
  /** The customer's newest order still in progress. */
  order: { id: string; number: number; status: OrderStatus; fulfillment: FulfillmentType } | null;
}

export type SalesRange = "today" | "7d" | "30d";

/** Admin order history: which orders to list. "ended" = completed or cancelled. */
export type OrderHistoryFilter = "all" | "active" | "ended" | "completed" | "cancelled";

/** An order as the admin sees it in the history, with who handed it over. */
export interface AdminOrder extends Order {
  /** The customer's loyalty account, for the link to their page (null if deleted). */
  accountId: string | null;
  /** Staff member who marked it delivered. */
  completedByName: string | null;
}

export interface OrderHistoryPage {
  items: AdminOrder[];
  /** Orders matching the filter (all pages). */
  total: number;
  page: number;
  pageSize: number;
  /** Per state, for the period and search (ignoring the state filter). */
  counts: { all: number; active: number; completed: number; cancelled: number };
  /** Sales of the completed orders in the filter. */
  revenueHalalas: number;
}

/** Admin sales dashboard: completed orders in the range, and the same span just before it. */
export interface SalesReport {
  range: SalesRange;
  orders: number;
  revenueHalalas: number;
  cancelled: number;
  previous: { orders: number; revenueHalalas: number };
  /** One entry per day of the range (shop time), oldest first. */
  days: { date: string; orders: number; revenueHalalas: number }[];
  /** Orders per weekday (0 = Sunday) and hour (shop time); empty slots are left out. */
  hours: { weekday: number; hour: number; orders: number }[];
  topItems: { nameAr: string; optionNameAr: string | null; quantity: number; revenueHalalas: number }[];
}

/** How fast orders were served, for orders placed in a period. Minutes; null when there is nothing to measure. */
export interface ServicePeriod {
  completed: number;
  cancelled: number;
  /** Placed to accepted. */
  acceptMinutes: number | null;
  /** Accepted to ready (or out for delivery). */
  prepMinutes: number | null;
  /** Placed to ready: what the customer waits. */
  waitMinutes: number | null;
  /** Completed orders that took longer than SLOW_ORDER_MINUTES to be ready. */
  slow: number;
}

export const SLOW_ORDER_MINUTES = 15;

export interface ServiceReport {
  current: ServicePeriod;
  previous: ServicePeriod;
  /** Most common cancellations in the period; reason null = none given. */
  reasons: { by: "customer" | "staff"; reason: string | null; count: number }[];
}

/** The sales dashboard: sales plus service speed and cancellations. */
export type SalesDashboard = SalesReport & { service: ServiceReport };

/** Ticket colours on the staff board: minutes since the order was placed. */
export const ORDER_WARN_MINUTES = 5;
export const ORDER_LATE_MINUTES = 10;
export function orderUrgency(createdAt: string, now: number): "ok" | "warn" | "late" {
  const minutes = (now - new Date(createdAt).getTime()) / 60_000;
  return minutes >= ORDER_LATE_MINUTES ? "late" : minutes >= ORDER_WARN_MINUTES ? "warn" : "ok";
}

/** Per-user push switches. Offers are opt-in; the staff ones only apply to staff/admin. */
export interface NotificationPrefs {
  offers: boolean;
  newOrders: boolean;
  dailySummary: boolean;
  /** Admins: a push when a customer gives one or two stars. */
  lowRatings: boolean;
}

/** Ratings at or below this alert the admins. */
export const LOW_RATING_MAX = 2;
/** Where a low-rating alert opens. */
export const RATINGS_PAGE = "/staff/admin/engage?tab=ratings";

export interface Broadcast {
  id: string;
  title: string;
  body: string;
  recipients: number;
  sent: number;
  createdAt: string;
  /** Set for an offer sent later by the server; null = sent from the page right away. */
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  cancelledAt: string | null;
}

/** How far ahead an offer can be scheduled. */
export const BROADCAST_SCHEDULE_MAX_DAYS = 30;

export const BROADCAST_TITLE_MAX = 40;
export const BROADCAST_BODY_MAX = 180;

export interface PlaceOrderRequest {
  couponCode?: string;
  giftCups?: number;
  useBalance?: boolean;
  items: { menuItemId: string; quantity: number; note?: string; optionId?: string }[];
  fulfillment: FulfillmentType;
  phone: string;
  car?: CarDetails;
  /** Free text, from app versions before saved cars. */
  carDescription?: string;
  deliveryAddress?: string;
  deliveryLat?: number;
  deliveryLng?: number;
  note?: string;
  useReward?: boolean;
  idempotencyKey: string;
}

export const ACTIVE_STATUSES: readonly OrderStatus[] = ["new", "preparing", "ready", "out_for_delivery"];

export function isActiveStatus(status: OrderStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

/** The next step staff take from a status, or null when the order is closed. */
export function nextStatus(order: Pick<Order, "status" | "fulfillment">): OrderStatus | null {
  switch (order.status) {
    case "new":
      return "preparing";
    case "preparing":
      return "ready";
    case "ready":
      return order.fulfillment === "delivery" ? "out_for_delivery" : "completed";
    case "out_for_delivery":
      return "completed";
    default:
      return null;
  }
}

export const STATUS_LABELS_AR: Record<OrderStatus, string> = {
  new: "طلب جديد",
  preparing: "قيد التحضير",
  ready: "جاهز",
  out_for_delivery: "في الطريق إليك",
  completed: "تم التسليم",
  cancelled: "ملغي",
};

export const FULFILLMENT_LABELS_AR: Record<FulfillmentType, string> = {
  pickup: "استلام من الكاشير",
  curbside: "استلام من السيارة",
  delivery: "توصيل",
};

export const CATEGORY_LABELS_AR: Record<MenuCategory, string> = {
  drink: "المشروبات",
  dessert: "الحلويات",
  box: "البوكسات",
};

export const STATUS_LABELS_EN: Record<OrderStatus, string> = {
  new: "New order",
  preparing: "Preparing",
  ready: "Ready",
  out_for_delivery: "On its way",
  completed: "Delivered",
  cancelled: "Cancelled",
};

export const FULFILLMENT_LABELS_EN: Record<FulfillmentType, string> = {
  pickup: "Pick up at the counter",
  curbside: "Curbside pickup",
  delivery: "Delivery",
};

export const CATEGORY_LABELS_EN: Record<MenuCategory, string> = {
  drink: "Drinks",
  dessert: "Desserts",
  box: "Boxes",
};

export const WEEKDAY_LABELS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export const WEEKDAY_LABELS_AR = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];

/** 1500 -> "15", 1550 -> "15.50" (Western digits, like the rest of the app). */
export function formatSar(halalas: number): string {
  const riyals = halalas / 100;
  return Number.isInteger(riyals) ? String(riyals) : riyals.toFixed(2);
}

/** Converts Arabic-Indic (٠-٩) and Persian (۰-۹) digits to Latin digits. */
export function toLatinDigits(input: string): string {
  return input
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));
}

/**
 * Normalizes Saudi mobile numbers to "05XXXXXXXX".
 * Accepts Arabic-Indic digits, spaces, dashes, "+966", "00966" and "966".
 */
export function normalizeSaudiPhone(input: string): string | null {
  let digits = toLatinDigits(input).replace(/[\s\-()‎‏]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (digits.startsWith("00966")) digits = digits.slice(5);
  else if (digits.startsWith("966")) digits = digits.slice(3);
  if (/^5\d{8}$/.test(digits)) digits = `0${digits}`;
  return /^05\d{8}$/.test(digits) ? digits : null;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidHhMm(value: string): boolean {
  return HHMM.test(value);
}
