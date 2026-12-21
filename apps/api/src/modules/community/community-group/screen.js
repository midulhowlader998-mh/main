// Screen view-models (bn/en). Honest empty states: no sample groups,
// no invented member counts. Buttons follow the viewer's real role.
const T = {
  bn: { mine: "আমার গ্রুপ", discover: "আবিষ্কার করুন", emptyMine: "আপনি এখনো কোনো গ্রুপে নেই।", emptyDiscover: "আবিষ্কারের মতো খোলা গ্রুপ এখন নেই।", create: "গ্রুপ তৈরি করুন", members: "সদস্য", announcements: "ঘোষণা", discussions: "আলোচনা", emptyPosts: "এখনো কোনো পোস্ট নেই।", post: "পোস্ট করুন", join: "যোগ দিন", pending: "অনুমোদনের অপেক্ষায়", manage: "পরিচালনা", pendingJoins: "অপেক্ষমাণ আবেদন", reports: "অভিযোগের সারি", rules: "গ্রুপের নিয়ম", readonly: "শুধু পড়া যাবে", archived: "সংরক্ষিত গ্রুপ — শুধু পড়া যাবে" },
  en: { mine: "My groups", discover: "Discover", emptyMine: "You are not in any group yet.", emptyDiscover: "No open groups to discover right now.", create: "Create a group", members: "members", announcements: "Announcements", discussions: "Discussions", emptyPosts: "No posts yet.", post: "Post", join: "Join", pending: "Waiting for approval", manage: "Manage", pendingJoins: "Pending requests", reports: "Report queue", rules: "Group rules", readonly: "Read-only", archived: "Archived group — read-only" },
};
const t = (lang) => T[lang === "en" ? "en" : "bn"];
const card = (g, lang) => ({ id: g.id, slug: g.slug, name: g.name, description: g.description,
  memberLabel: `${g.memberCount} ${t(lang).members}`, memberCount: g.memberCount,
  myRole: g.myRole, joinLabel: g.myStatus === "pending" ? t(lang).pending : g.myRole ? null : t(lang).join });

export function groupListScreen({ mine, discover }, lang = "bn") {
  const s = t(lang);
  return { title: s.mine, createLabel: s.create,
    mine: mine.map((g) => card(g, lang)), discover: discover.map((g) => card(g, lang)),
    emptyMine: mine.length ? null : s.emptyMine,
    emptyDiscover: discover.length ? null : s.emptyDiscover };
}
export function groupDetailScreen(group, { announcements, discussions }, lang = "bn") {
  const s = t(lang);
  const canPost = ["owner", "moderator", "member"].includes(group.myRole) && !group.archived;
  return { name: group.name, rulesTitle: s.rules, rules: group.rules,
    memberLabel: `${group.memberCount} ${s.members}`,
    banner: group.archived ? s.archived : group.myRole === "readonly" ? s.readonly : null,
    announcementsTitle: s.announcements, discussionsTitle: s.discussions,
    announcements, discussions,
    emptyPosts: announcements.length + discussions.length ? null : s.emptyPosts,
    postLabel: canPost ? s.post : null,
    manageLabel: ["owner", "moderator"].includes(group.myRole) ? s.manage : null };
}
export function groupManageScreen({ pending, reports }, lang = "bn") {
  const s = t(lang);
  return { title: s.manage, pendingTitle: s.pendingJoins, pending,
    reportsTitle: s.reports, reports,
    emptyPending: pending.length ? null : s.emptyPosts.replace(/পোস্ট|posts/, lang === "en" ? "requests" : "আবেদন") };
}
