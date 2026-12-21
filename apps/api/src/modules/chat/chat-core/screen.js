import { ERROR_TEXT } from "./errors.js";
/** Screen models (step 493): conversation list + conversation, mobile
 * cards, bn/en. Pure functions over service views; they add no data and
 * no sample chat, so hidden/blocked/deleted content cannot leak through
 * a screen. Delivery/read labels mirror the honest service state only. */
const TEXT = {
  bn: { listTitle: "বার্তা", convTitle: "কথোপকথন",
    emptyList: "এখনো কোনো কথোপকথন নেই। অর্ডার বা চুক্তি থেকে বার্তা শুরু হবে।",
    emptyMessages: "এখনো কোনো বার্তা নেই।",
    unread: "অপঠিত", archived: "শুধু-পড়ার (প্রসঙ্গ বন্ধ)", edited: "সম্পাদিত",
    deleted: "বার্তা সরানো হয়েছে", hidden: "বার্তা লুকানো", blocked: "ব্লক করা ব্যক্তির বার্তা",
    attachment: "সংযুক্ত ফাইল", attachmentRemoved: "সংযুক্ত ফাইল সরানো হয়েছে",
    delivery: { stored: "সংরক্ষিত, পৌঁছানো নিশ্চিত নয়", not_connected: "সংরক্ষিত; পৌঁছানোর ব্যবস্থা যুক্ত নেই",
      delivered: "পৌঁছেছে", partially_delivered: "আংশিক পৌঁছেছে",
      delivery_failed_retryable: "পৌঁছানো ব্যর্থ; আবার চেষ্টা করা যাবে" },
    read: "পড়া হয়েছে", notRead: "এখনো পড়া হয়নি",
    warning: { outside_contact: "সতর্কতা: বাইরে যোগাযোগের তথ্য — প্রতারণার ঝুঁকি, প্ল্যাটফর্মের ভেতরে থাকুন।",
      outside_payment: "সতর্কতা: বাইরে টাকা পাঠানোর অনুরোধ — প্ল্যাটফর্মের বাইরে টাকা পাঠাবেন না।" },
    notice: "চ্যাটে টাকার লেনদেন হয় না; মূল্য বা শর্তের আলোচনা চুক্তিতে বাঁধা না পড়লে তা প্রতিশ্রুতি নয়।",
    context: { order: "অর্ডার", contract: "চুক্তি", classroom: "শ্রেণিকক্ষ", group: "গ্রুপ", support: "সহায়তা" } },
  en: { listTitle: "Messages", convTitle: "Conversation",
    emptyList: "No conversations yet. Messaging starts from an order or contract.",
    emptyMessages: "No messages yet.",
    unread: "unread", archived: "Read-only (context closed)", edited: "Edited",
    deleted: "Message removed", hidden: "Message hidden", blocked: "Message from a blocked person",
    attachment: "Attachment", attachmentRemoved: "Attachment removed",
    delivery: { stored: "Stored, delivery not confirmed", not_connected: "Stored; delivery is not connected",
      delivered: "Delivered", partially_delivered: "Partially delivered",
      delivery_failed_retryable: "Delivery failed; can retry" },
    read: "Read", notRead: "Not read yet",
    warning: { outside_contact: "Warning: outside contact details — fraud risk, stay on the platform.",
      outside_payment: "Warning: request to pay outside — do not send money off-platform." },
    notice: "No money moves in chat; price or terms discussed here are not a commitment unless bound in the contract.",
    context: { order: "Order", contract: "Contract", classroom: "Classroom", group: "Group", support: "Support" } },
};
const t = (locale) => TEXT[locale === "en" ? "en" : "bn"];
const pick = (locale, bn, en) => (locale === "en" ? (en ?? bn) : (bn ?? en)) ?? null;
export const escapeHtml = (s) => (s ?? "").replace(/[&<>"]/g,
  (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));

export function chatListScreen(list, locale = "bn") {
  const x = t(locale);
  const cards = (list?.conversations ?? []).map((conv) => ({ conversationId: conv.id, layout: "card",
    contextLabel: pick(locale, conv.contextLabelBn, conv.contextLabelEn)
      ?? x.context[conv.contextType] ?? conv.contextType,
    contextTypeLabel: x.context[conv.contextType] ?? conv.contextType,
    badges: [conv.unreadCount ? `${conv.unreadCount} ${x.unread}` : null,
      conv.state === "archived" ? x.archived : null].filter(Boolean),
    lastMessagePreview: conv.lastMessage
      ? pick(locale, conv.lastMessage.bodyBn, conv.lastMessage.bodyEn) : null }));
  return { screen: "chat_list", locale, title: x.listTitle, layout: "mobile_card_list",
    notice: x.notice, emptyState: cards.length ? null : { message: x.emptyList }, cards };
}
export function chatConversationScreen(detail, locale = "bn") {
  const x = t(locale);
  if (!detail?.conversation) return { screen: "chat_conversation", locale, title: x.convTitle, conversation: null };
  const conv = detail.conversation;
  const messages = (detail.messages ?? []).map((m) => {
    const body = pick(locale, m.bodyBn, m.bodyEn);
    return { messageId: m.id, layout: "card", senderId: m.senderId,
      body: m.state === "visible" ? body : null,
      bodyHtml: m.state === "visible" ? escapeHtml(body) : null,
      stateLabel: m.state === "deleted" ? x.deleted : m.state === "hidden" ? x.hidden
        : m.state === "blocked" ? x.blocked : null,
      badges: [m.editCount ? x.edited : null].filter(Boolean),
      attachmentLabel: m.attachment ? (m.attachment.removed ? x.attachmentRemoved
        : `${x.attachment}: ${m.attachment.name}`) : null,
      deliveryLabel: x.delivery[m.delivery?.status] ?? m.delivery?.status ?? null,
      readLabel: m.readBy?.length ? x.read : x.notRead,
      warnings: (m.warnings ?? []).map((w) => x.warning[w] ?? w) };
  });
  return { screen: "chat_conversation", locale, title: x.convTitle, layout: "mobile_card_list",
    notice: x.notice,
    conversation: { conversationId: conv.id,
      contextLabel: pick(locale, conv.contextLabelBn, conv.contextLabelEn)
        ?? x.context[conv.contextType] ?? conv.contextType,
      badges: [conv.state === "archived" ? x.archived : null,
        conv.unreadCount ? `${conv.unreadCount} ${x.unread}` : null].filter(Boolean) },
    emptyState: messages.length ? null : { message: x.emptyMessages }, messages };
}
export function chatErrorScreen(error, locale = "bn") {
  const code = error?.code ?? "VALIDATION"; const text = ERROR_TEXT[code] ?? ERROR_TEXT.VALIDATION;
  return { screen: "chat_error", locale, code, message: locale === "en" ? text.en : text.bn };
}
