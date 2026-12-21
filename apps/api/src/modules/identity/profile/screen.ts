import type {
  OwnerProfileView,
  ProfileLocale,
  PublicProfileView,
  Visibility,
} from "./types.ts";
import { BIO_MAX, DISPLAY_NAME_MAX } from "./validation.ts";

/**
 * Profile screen render (steps 51-55), framework-agnostic HTML the
 * web app mounts at wiring time. The card renders exactly the API
 * view it is given — hidden fields are already absent — and the edit
 * form embeds the public preview through the same card render, so
 * screen and API cannot tell different truths. All user text is
 * escaped; bio is plain text, never a link. The edit control exists
 * only when the API said canEdit (the owner); another person's
 * profile never carries one.
 */

export const PROFILE_STRINGS = {
  bn: {
    title: "প্রোফাইল",
    edit: "প্রোফাইল সম্পাদনা",
    displayName: "প্রদর্শন-নাম",
    bio: "পরিচিতি",
    locale: "ভাষা-পছন্দ",
    localeBn: "বাংলা",
    localeEn: "English",
    bioVisibility: "পরিচিতি কে দেখতে পাবে",
    localeVisibility: "ভাষা-পছন্দ কে দেখতে পাবে",
    avatarVisibility: "ছবি কে দেখতে পাবে",
    visibilityPublic: "সবাই",
    visibilityMembers: "একই প্রতিষ্ঠানের সদস্য",
    visibilityPrivate: "শুধু আমি",
    save: "সংরক্ষণ করুন",
    preview: "প্রকাশ্যে যেমন দেখাবে",
    noBio: "পরিচিতি দেওয়া হয়নি।",
    photoAlt: "প্রোফাইল ছবি",
    initialsLabel: "ছবি নেই, নামের আদ্যক্ষর",
    nameChanges: "নাম বদল বাকি",
    conflict: "অন্য যন্ত্রে প্রোফাইল বদলেছে। পাতা আবার লোড করে চেষ্টা করুন।",
  },
  en: {
    title: "Profile",
    edit: "Edit profile",
    displayName: "Display name",
    bio: "Bio",
    locale: "Language preference",
    localeBn: "বাংলা",
    localeEn: "English",
    bioVisibility: "Who can see the bio",
    localeVisibility: "Who can see the language preference",
    avatarVisibility: "Who can see the photo",
    visibilityPublic: "Everyone",
    visibilityMembers: "Members of the same institution",
    visibilityPrivate: "Only me",
    save: "Save",
    preview: "How the public sees it",
    noBio: "No bio given.",
    photoAlt: "Profile photo",
    initialsLabel: "No photo, name initials",
    nameChanges: "Name changes left",
    conflict: "This profile changed on another device. Reload and try again.",
  },
} as const;

export type ProfileStringKey = keyof (typeof PROFILE_STRINGS)["bn"];

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function avatarHtml(
  locale: ProfileLocale,
  view: PublicProfileView,
): string {
  const t = PROFILE_STRINGS[locale];
  if (view.avatarUrl && view.avatarUrl.startsWith("https://")) {
    return `<img class="profile-avatar" src="${escapeHtml(view.avatarUrl)}" ` +
      `alt="${escapeHtml(t.photoAlt)}" width="72" height="72">`;
  }
  return `<span class="profile-avatar profile-initials" role="img" ` +
    `aria-label="${escapeHtml(t.initialsLabel)}">` +
    `${escapeHtml(view.initials)}</span>`;
}

export function renderProfileCard(
  locale: ProfileLocale,
  view: PublicProfileView,
): string {
  const t = PROFILE_STRINGS[locale];
  const bio = view.bio !== undefined
    ? (view.bio === ""
        ? `<p class="profile-bio profile-empty">${escapeHtml(t.noBio)}</p>`
        : `<p class="profile-bio" style="white-space:pre-wrap">${escapeHtml(view.bio)}</p>`)
    : "";
  const edit = view.canEdit
    ? `<p class="profile-actions"><a class="btn" href="#/profile/edit">` +
      `${escapeHtml(t.edit)}</a></p>`
    : "";
  return `<section class="profile-card" aria-label="${escapeHtml(t.title)}">` +
    avatarHtml(locale, view) +
    `<h2 class="profile-name">${escapeHtml(view.displayName)}</h2>` +
    `<p class="profile-handle">@${escapeHtml(view.handle)}</p>` +
    bio + edit + `</section>`;
}

function visibilityOptions(
  locale: ProfileLocale,
  selected: Visibility,
): string {
  const t = PROFILE_STRINGS[locale];
  const options: Array<[Visibility, string]> = [
    ["public", t.visibilityPublic],
    ["members", t.visibilityMembers],
    ["private", t.visibilityPrivate],
  ];
  return options.map(([value, label]) =>
    `<option value="${value}"${value === selected ? " selected" : ""}>` +
    `${escapeHtml(label)}</option>`).join("");
}

/**
 * Edit form for the owner only. The caller passes the owner view from
 * GET /profile; expectedVersion rides along so a second device's save
 * conflicts honestly instead of overwriting. Mobile: one column,
 * labelled controls, maxlength mirrors the server limits.
 */
export function renderProfileEditForm(
  locale: ProfileLocale,
  view: OwnerProfileView,
  options?: { conflict?: boolean },
): string {
  const t = PROFILE_STRINGS[locale];
  const conflict = options?.conflict
    ? `<p class="alert" role="alert">${escapeHtml(t.conflict)}</p>`
    : "";
  return `<section class="profile-edit" aria-label="${escapeHtml(t.edit)}">` +
    `<h2>${escapeHtml(t.edit)}</h2>${conflict}` +
    `<form data-action="profile-update" method="post">` +
    `<input type="hidden" name="expectedVersion" value="${view.version}">` +
    `<label>${escapeHtml(t.displayName)}` +
    `<input name="displayName" maxlength="${DISPLAY_NAME_MAX}" required ` +
    `value="${escapeHtml(view.displayName)}"></label>` +
    `<p class="profile-hint">${escapeHtml(t.nameChanges)}: ` +
    `${view.nameChanges.remaining}/${view.nameChanges.limit}</p>` +
    `<label>${escapeHtml(t.bio)}` +
    `<textarea name="bio" maxlength="${BIO_MAX}" rows="4">` +
    `${escapeHtml(view.bio)}</textarea></label>` +
    `<label>${escapeHtml(t.locale)}<select name="locale">` +
    `<option value="bn"${view.locale === "bn" ? " selected" : ""}>${escapeHtml(t.localeBn)}</option>` +
    `<option value="en"${view.locale === "en" ? " selected" : ""}>${escapeHtml(t.localeEn)}</option>` +
    `</select></label>` +
    `<label>${escapeHtml(t.bioVisibility)}` +
    `<select name="bioVisibility">${visibilityOptions(locale, view.visibility.bio)}</select></label>` +
    `<label>${escapeHtml(t.localeVisibility)}` +
    `<select name="localeVisibility">${visibilityOptions(locale, view.visibility.locale)}</select></label>` +
    `<label>${escapeHtml(t.avatarVisibility)}` +
    `<select name="avatarVisibility">${visibilityOptions(locale, view.visibility.avatar)}</select></label>` +
    `<button type="submit" class="btn btn-primary">${escapeHtml(t.save)}</button>` +
    `</form>` +
    `<h3>${escapeHtml(t.preview)}</h3>` +
    renderProfileCard(locale, view.publicPreview) +
    `</section>`;
}
