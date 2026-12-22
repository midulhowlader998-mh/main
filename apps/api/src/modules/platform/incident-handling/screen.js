// ধাপ ৭৫৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। বিজ্ঞপ্তি
// পাঠানো না হলে not_sent সৎভাবে দেখায়; শিশু-নিরাপত্তা উত্থাপন
// অপেক্ষমাণ থাকলে তা দেখায় কিন্তু শিশুর কোনো তথ্য পর্দায় নেই।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages, severityMessages, statusMessages,
  categoryMessages, notificationMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "ঘটনা মোকাবিলা", en: "Incident handling" },
  notBound: { bn: "বিজ্ঞপ্তি পোর্ট যুক্ত নয়; বিজ্ঞপ্তি পাঠানো হয়নি বলে লেখা থাকে, পাঠানোর ভান করা হয় না।",
    en: "No notification port is connected; notifications are recorded as not sent, never faked." },
  bound: { bn: "বিজ্ঞপ্তি পোর্ট যুক্ত আছে; পোর্ট নিশ্চিত করলেই পাঠানো হয়েছে ধরা হয়।",
    en: "A notification port is connected; sent is claimed only when the port confirms." },
  incidents: { bn: "ঘটনা", en: "Incidents" },
  noIncidents: { bn: "এখনো কোনো ঘটনা নথিভুক্ত হয়নি।", en: "No incidents recorded yet." },
  commander: { bn: "দায়িত্বপ্রাপ্ত commander", en: "Incident commander" },
  noCommander: { bn: "commander ঠিক হয়নি", en: "No commander assigned" },
  childPending: { bn: "শিশু-নিরাপত্তা উত্থাপন অপেক্ষমাণ — কর্মকর্তার ছাড়পত্র লাগবে",
    en: "Child-safety escalation pending — officer clearance required" },
  childCleared: { bn: "শিশু-নিরাপত্তা ছাড়পত্র পাওয়া গেছে", en: "Child-safety clearance received" },
  timeline: { bn: "সময়রেখা (শুধু যোগ হয়, মোছা/বদলানো যায় না)", en: "Timeline (append-only)" },
  postmortem: { bn: "postmortem", en: "Postmortem" },
  noPostmortem: { bn: "postmortem এখনো জমা হয়নি; তা ছাড়া ঘটনা বন্ধ হবে না।",
    en: "No postmortem yet; the incident cannot close without one." },
  draft: { bn: "অনুমোদন বাকি", en: "Awaiting approval" },
  approved: { bn: "অনুমোদিত", en: "Approved" },
  openActions: { bn: "বাকি পুনরাবৃত্তি-রোধী কাজ", en: "Open recurrence-prevention actions" },
  notifications: { bn: "বিজ্ঞপ্তি", en: "Notifications" },
  publicUpdates: { bn: "প্রকাশিত অবস্থা-বার্তা", en: "Published status updates" },
  noPublicUpdates: { bn: "ব্যবহারকারীর জন্য এখনো কোনো অবস্থা-বার্তা প্রকাশ হয়নি।",
    en: "No public status update has been published yet." },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function incidentHandlingScreen({ incidents = [],
  notificationBound = false, role = "support" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const byStatus = {};
  for (const inc of incidents)
    byStatus[inc.status] = (byStatus[inc.status] ?? 0) + 1;
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    notification: { bound: Boolean(notificationBound),
      stateLabel: pick(notificationBound ? L.bound : L.notBound, loc) },
    byStatus,
    incidents: { label: pick(L.incidents, loc), total: incidents.length,
      emptyLabel: incidents.length ? null : pick(L.noIncidents, loc),
      cards: incidents.map((inc) => {
        const publicUpdates = (inc.statusUpdates ?? [])
          .filter((u) => u.visibility === "public");
        const openActions = (inc.actions ?? [])
          .filter((x) => x.status === "open").length;
        return { incidentId: inc.incidentId,
          title: escapeHtml(inc.title),
          category: inc.category,
          categoryLabel: pick(categoryMessages(inc.category), loc),
          severity: inc.severity,
          severityLabel: pick(severityMessages(inc.severity), loc),
          status: inc.status,
          statusLabel: pick(statusMessages(inc.status), loc),
          commanderLabel: pick(L.commander, loc),
          commanderId: inc.commanderId ?? null,
          noCommanderLabel: inc.commanderId
            ? null : pick(L.noCommander, loc),
          childSafety: Boolean(inc.childSafety),
          childSafetyLabel: inc.childSafetyEscalation?.status === "pending"
            ? pick(L.childPending, loc)
            : inc.childSafety ? pick(L.childCleared, loc) : null,
          timelineLabel: pick(L.timeline, loc),
          timelineCount: inc.timelineCount ?? 0,
          postmortemLabel: pick(L.postmortem, loc),
          postmortemStatus: inc.postmortem?.status ?? null,
          postmortemStateLabel: inc.postmortem
            ? pick(inc.postmortem.status === "approved"
              ? L.approved : L.draft, loc)
            : pick(L.noPostmortem, loc),
          openActionsLabel: pick(L.openActions, loc),
          openActions,
          publicUpdatesLabel: pick(L.publicUpdates, loc),
          publicUpdates: publicUpdates.length,
          noPublicUpdatesLabel: publicUpdates.length
            ? null : pick(L.noPublicUpdates, loc),
          notificationsLabel: pick(L.notifications, loc),
          notifications: (inc.notifications ?? []).map((n) => ({
            event: n.event, recipientType: n.recipientType,
            status: n.status, reason: n.reason,
            label: pick(notificationMessages(n.status), loc) })) };
      }) },
  };
}
export function incidentHandlingErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}
