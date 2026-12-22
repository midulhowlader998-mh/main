export class PodcastError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message); this.name = "PodcastError"; this.code = code; this.status = status;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, status = 400, details) => {
  throw new PodcastError(code, message, status, details);
};
export const ERROR_TEXT = Object.freeze({
  VALIDATION: { bn: "তথ্য ঠিকভাবে দিন।", en: "Please correct the submitted details." },
  FORBIDDEN_FIELD: { bn: "এই তথ্য পাঠানো যাবে না।", en: "This field must not be submitted." },
  FORBIDDEN: { bn: "এই কাজের অনুমতি নেই।", en: "You are not allowed to do this." },
  NOT_FOUND: { bn: "অনুষ্ঠান বা পর্ব পাওয়া যায়নি।", en: "The show or episode was not found." },
  SLUG_TAKEN: { bn: "এই ঠিকানা-নাম ইতিমধ্যে নেওয়া হয়েছে।", en: "That address name is already taken." },
  EPISODE_NUMBER_TAKEN: { bn: "এই নম্বরের পর্ব ইতিমধ্যে আছে।", en: "An episode with that number already exists." },
  RIGHTS_REQUIRED: { bn: "অডিওর অধিকার-ঘোষণা ছাড়া এগোনো যাবে না।", en: "A rights declaration for the audio is required first." },
  FILE_PORT_UNBOUND: { bn: "ফাইল যাচাইয়ের ব্যবস্থা এখনো যুক্ত নয়, তাই পর্ব প্রস্তুত বা প্রকাশিত হয়নি।", en: "File verification is not connected yet, so the episode is not ready or published." },
  STREAM_PORT_UNBOUND: { bn: "শোনার ব্যবস্থা এখনো যুক্ত নয়, তাই কোনো শোনার ঠিকানা দেওয়া হয়নি।", en: "Playback is not connected yet, so no listening address was issued." },
  ENTITLEMENT_PORT_UNBOUND: { bn: "সদস্যপদ যাচাইয়ের ব্যবস্থা এখনো যুক্ত নয়, তাই সদস্য-পর্ব খোলা হয়নি।", en: "Membership checking is not connected yet, so this members-only episode was not opened." },
  ENTITLEMENT_UNAVAILABLE: { bn: "সদস্যপদ যাচাই করা যায়নি, তাই পর্ব খোলা হয়নি।", en: "Membership could not be verified, so the episode was not opened." },
  MEMBERS_ONLY: { bn: "এই পর্ব শুধু সদস্যদের জন্য।", en: "This episode is for members only." },
  CHILD_SAFETY: { bn: "শিশু-কিশোরের জন্য অভিভাবকের সম্মতি ও বয়স-উপযোগী পর্ব লাগবে।", en: "Minors need guardian consent and an age-appropriate episode." },
  INVALID_STATE: { bn: "পর্বের বর্তমান অবস্থায় এই কাজ করা যাবে না।", en: "This cannot be done in the episode's current state." },
  MEDIA_TYPE: { bn: "শুধু অনুমোদিত অডিও ফাইল দেওয়া যাবে।", en: "Only approved audio file types are accepted." },
  MEDIA_TOO_LARGE: { bn: "অডিও ফাইলটি অনুমোদিত আকারের চেয়ে বড়।", en: "The audio file is larger than the allowed size." },
  MEDIA_NOT_VERIFIED: { bn: "অডিও ফাইল যাচাই হয়নি, তাই পর্বের অবস্থা বদলায়নি।", en: "The audio file was not verified, so the episode state did not change." },
  MEDIA_DUPLICATE: { bn: "একই অডিও ইতিমধ্যে অন্য পর্বে আছে।", en: "The same audio already exists on another episode." },
  LIMIT: { bn: "সীমা পূর্ণ হয়ে গেছে।", en: "The limit has been reached." },
  MODULE_DISABLED: { bn: "পডকাস্টের নতুন লেখা বন্ধ আছে; প্রত্যাহার ও অনুসরণ-বাতিল তবু চলবে।", en: "New podcast writes are disabled; withdrawal and unfollowing still work." },
});
export const errorMessages = (code) => ERROR_TEXT[code] ?? { bn: "পডকাস্টের কাজটি করা যায়নি।", en: "The podcast action could not be completed." };
