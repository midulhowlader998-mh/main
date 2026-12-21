/**
 * Bangla labels for permission codes, composed from a segment dictionary.
 * Every segment of every catalog code must have exactly one Bangla word;
 * a new catalog segment without a label fails loudly here (and in tests)
 * instead of silently falling back to English on a Bangla screen.
 */
import { PERMISSIONS } from "../catalog.js";
import { fail } from "../errors.js";

export const SEGMENT_LABELS_BN = Object.freeze({
  platform: "প্ল্যাটফর্ম",
  tenant: "ভাড়াটে",
  read: "দেখা",
  review: "পর্যালোচনা",
  create: "তৈরি",
  suspend: "স্থগিত",
  delete: "মোছা",
  user: "ব্যবহারকারী",
  rbac: "ভূমিকা-অনুমতি",
  assign: "বরাদ্দ",
  revoke: "প্রত্যাহার",
  audit: "অডিট",
  export: "রপ্তানি",
  billing: "বিলিং",
  plan: "প্ল্যান",
  refund: "ফেরত",
  wallet: "ওয়ালেট",
  operate: "পরিচালনা",
  points: "পয়েন্ট",
  payment: "পেমেন্ট",
  content: "বিষয়বস্তু",
  moderate: "মডারেশন",
  support: "সহায়তা",
  reply: "উত্তর",
  system: "সিস্টেম",
  configure: "কনফিগার",
  kill_switch: "কিল-সুইচ",
  toggle: "চালু-বন্ধ",
  terms: "শর্তাবলি",
  reserved_names: "সংরক্ষিত নাম",
  manage: "ব্যবস্থাপনা",
  profile: "প্রোফাইল",
  update: "হালনাগাদ",
  member: "সদস্য",
  invite: "আমন্ত্রণ",
  remove: "সরানো",
  custom: "কাস্টম",
  write: "লেখা",
  sell: "বিক্রি",
  resource: "সম্পদ",
  publish: "প্রকাশ",
  settings: "সেটিংস",
  integration: "ইন্টিগ্রেশন",
  data: "তথ্য",
  institution: "প্রতিষ্ঠান",
  exam: "পরীক্ষা",
  attempt: "অংশগ্রহণ",
  attendance: "উপস্থিতি",
  self: "নিজের",
  fees: "ফি",
  collect: "সংগ্রহ",
  admission: "ভর্তি",
});

/** Bangla display label for one permission code, e.g. "ভাড়াটে · সদস্য · দেখা". */
export function permissionLabelBn(code) {
  const parts = String(code).split(".").map((segment) => {
    const label = SEGMENT_LABELS_BN[segment];
    if (!label) {
      fail("LABEL_MISSING", `no Bangla label for permission segment: ${segment}`,
        { status: 500 });
    }
    return label;
  });
  return parts.join(" · ");
}

// Import-time invariant, same spirit as catalog.js: a catalog code whose
// Bangla label cannot be built must never boot a half-labelled matrix.
for (const perm of PERMISSIONS) permissionLabelBn(perm.code);
