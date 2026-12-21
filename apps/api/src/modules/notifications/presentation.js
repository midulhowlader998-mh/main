import { escapeHtml } from "./templates.js";

/**
 * Steps 71-75 screen layer (module-owned): BN/EN labels, bell
 * badge, empty state, mark-all, deleted-target and honest
 * no-provider push wording. The web/mobile screens are shared
 * wiring (coordinator mounts these strings); nothing here invents
 * a count — the badge and list come from the same service page.
 * Subject/body are user-influenced text: `subjectHtml`/`bodyHtml`
 * are escaped for any HTML surface; the raw fields stay for
 * text surfaces only.
 */
export const NOTIFICATION_LABELS = Object.freeze({
  bn: Object.freeze({
    title: "বিজ্ঞপ্তি",
    empty: "কোনো বিজ্ঞপ্তি নেই।",
    unread: "না-পড়া",
    markRead: "পড়া হয়েছে বলে চিহ্নিত করুন",
    markAllRead: "সব পড়া হয়েছে বলে চিহ্নিত করুন",
    allRead: "সব বিজ্ঞপ্তি পড়া হয়েছে।",
    targetMissing: "বিষয়টি আর নেই — হয়তো মুছে ফেলা হয়েছে।",
    pushNoProvider: "পুশ সরবরাহকারী যুক্ত নেই — এই বিজ্ঞপ্তি পাঠানো হয়নি।",
    loadMore: "আরও দেখুন",
  }),
  en: Object.freeze({
    title: "Notifications",
    empty: "No notifications.",
    unread: "Unread",
    markRead: "Mark as read",
    markAllRead: "Mark all as read",
    allRead: "All notifications are read.",
    targetMissing: "This item no longer exists — it may have been deleted.",
    pushNoProvider: "No push provider is configured — this was not sent.",
    loadMore: "Load more",
  }),
});

export function labelsFor(locale) {
  return NOTIFICATION_LABELS[locale === "en" ? "en" : "bn"];
}

/** Bell badge: hidden at 0, exact to 99, then "99+". */
export function badgeText(unreadCount) {
  const n = Number.isInteger(unreadCount) && unreadCount > 0 ? unreadCount : 0;
  if (n === 0) return null;
  return n > 99 ? "99+" : String(n);
}

/**
 * Present one inbox page ({ items, nextCursor, unreadCount })
 * for a screen. `targetExists(item)` is the host's existence
 * check for item.action; when it returns false the action is
 * dropped and an honest missing-target message replaces it —
 * the notification itself stays readable and markable.
 */
export function presentInbox(page, locale = "bn", { targetExists = null } = {}) {
  const labels = labelsFor(locale);
  const items = (page?.items ?? []).map((item) => {
    const missing = Boolean(item.action) && typeof targetExists === "function"
      && targetExists(item) === false;
    return {
      ...item,
      subjectHtml: escapeHtml(item.subject ?? ""),
      bodyHtml: escapeHtml(item.body ?? ""),
      unread: !item.readAt,
      action: missing ? null : (item.action ?? null),
      targetMissing: missing,
      targetMissingMessage: missing ? labels.targetMissing : null,
    };
  });
  return {
    title: labels.title,
    empty: items.length === 0,
    emptyMessage: items.length === 0 ? labels.empty : null,
    items,
    unreadCount: page?.unreadCount ?? 0,
    badge: badgeText(page?.unreadCount ?? 0),
    nextCursor: page?.nextCursor ?? null,
    labels,
  };
}

/** Honest per-delivery status wording; no_provider is never "sent". */
export function deliveryStatusLabel(delivery, locale = "bn") {
  const labels = labelsFor(locale);
  if (delivery?.channel === "push" && delivery?.status === "no_provider")
    return labels.pushNoProvider;
  return delivery?.status ?? null;
}
