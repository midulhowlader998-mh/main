import { ERROR_TEXT } from "./errors.js";
/** Screen models (step 463): list / detail / share, mobile cards, bn/en.
 * Pure functions over service views; they add no data and no sample
 * project, so hidden data cannot leak through a screen. */
const TEXT = {
  bn: { listTitle: "আমার প্রজেক্ট", detailTitle: "প্রজেক্টের বিবরণ", shareTitle: "ভাগ করে দেওয়া",
    empty: "এখনো কোনো প্রজেক্ট নেই।", createFirst: "প্রথম প্রজেক্ট তৈরি করুন",
    sharedWithMe: "আমার সঙ্গে ভাগ করা", own: "নিজের প্রজেক্ট", tasks: "কাজের তালিকা",
    notes: "নোট", progress: "অগ্রগতি", private: "শুধু নিজের", shared: "নির্দিষ্ট ব্যক্তির সঙ্গে ভাগ করা",
    linkLimited: "সীমিত লিংক", view: "দেখতে পারবেন", edit: "সম্পাদনা করতে পারবেন",
    noShares: "কারও সঙ্গে ভাগ করা হয়নি।", revoke: "প্রত্যাহার করুন",
    privateNotice: "প্রজেক্ট প্রকাশ্য তালিকা বা ফিডে যাবে না; ভাগ করলেই কেবল নির্দিষ্ট ব্যক্তি দেখবেন।",
    unverifiedFile: "ফাইল যাচাই হয়নি, তাই নামানো যাবে না",
    states: { active: "চলমান", paused: "থামানো", completed: "সম্পন্ন", archived: "সংরক্ষিত", deleted: "মুছে ফেলা" } },
  en: { listTitle: "My projects", detailTitle: "Project details", shareTitle: "Sharing",
    empty: "No projects yet.", createFirst: "Create your first project",
    sharedWithMe: "Shared with me", own: "Your projects", tasks: "Tasks",
    notes: "Notes", progress: "Progress", private: "Only you", shared: "Shared with named people",
    linkLimited: "Limited link", view: "Can view", edit: "Can edit",
    noShares: "Not shared with anyone.", revoke: "Revoke",
    privateNotice: "Projects never enter a public list or feed; only named people see a shared project.",
    unverifiedFile: "File not verified, so it cannot be downloaded",
    states: { active: "Active", paused: "Paused", completed: "Completed", archived: "Archived", deleted: "Deleted" } },
};
const t = (locale) => TEXT[locale === "en" ? "en" : "bn"];
const pick = (locale, bn, en) => (locale === "en" ? (en ?? bn) : (bn ?? en)) ?? null;
const visLabel = (x, v) => v === "link_limited" ? x.linkLimited : v === "shared" ? x.shared : x.private;
const card = (x, locale, p) => ({ projectId: p.id, layout: "card", title: pick(locale, p.titleBn, p.titleEn),
  stateLabel: x.states[p.status] ?? p.status, visibilityLabel: visLabel(x, p.visibility),
  progressLabel: `${x.progress}: ${p.progress.completed}/${p.progress.total} (${p.progress.percent}%)` });

export function personalProjectListScreen(list, locale = "bn") {
  const x = t(locale);
  const own = (list?.own ?? []).map((p) => card(x, locale, p));
  const shared = (list?.sharedWithMe ?? []).map((p) => card(x, locale, p));
  return { screen: "personal_project_list", locale, title: x.listTitle, layout: "mobile_card_list",
    privateNotice: x.privateNotice,
    emptyState: own.length || shared.length ? null : { message: x.empty, action: x.createFirst },
    sections: [{ label: x.own, cards: own }, { label: x.sharedWithMe, cards: shared }] };
}
export function personalProjectDetailScreen(project, locale = "bn") {
  const x = t(locale); if (!project) return { screen: "personal_project_detail", locale, title: x.detailTitle, project: null };
  return { screen: "personal_project_detail", locale, title: x.detailTitle, layout: "mobile_card_list",
    privateNotice: x.privateNotice, card: card(x, locale, project),
    goal: pick(locale, project.goalBn, project.goalEn),
    notes: { label: x.notes, value: pick(locale, project.noteBn, project.noteEn) },
    tasks: { label: x.tasks, items: project.tasks.map((task) => ({ taskId: task.id, title: pick(locale, task.titleBn, task.titleEn), done: task.done })) },
    attachments: project.attachments.map((a) => ({ fileName: a.fileName, downloadAllowed: a.downloadAllowed,
      notice: a.downloadAllowed ? null : x.unverifiedFile })),
    actions: project.capabilities };
}
export function personalProjectShareScreen(project, locale = "bn") {
  const x = t(locale);
  const shares = (project?.shares ?? []).map((s) => ({ userId: s.userId,
    permissionLabel: s.permission === "edit" ? x.edit : x.view, revokeLabel: x.revoke }));
  return { screen: "personal_project_share", locale, title: x.shareTitle, privateNotice: x.privateNotice,
    visibilityLabel: project ? visLabel(x, project.visibility) : x.private,
    emptyState: shares.length ? null : x.noShares, shares, hasLink: project?.hasLink ?? false };
}
export function personalProjectErrorScreen(error, locale = "bn") {
  const code = error?.code ?? "VALIDATION"; const text = ERROR_TEXT[code] ?? ERROR_TEXT.VALIDATION;
  return { screen: "personal_project_error", locale, code, message: locale === "en" ? text.en : text.bn };
}
