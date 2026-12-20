import { NotificationError } from "./errors.js";

/**
 * BN/EN templates. Both locales are mandatory at registration and must
 * use the same placeholder set, so a Bangla user never silently gets an
 * English (or half-rendered) message. Rendering is strict: a missing
 * variable is an error, never an empty string shipped to a user.
 */
export const LOCALES = Object.freeze(["bn", "en"]);
export const CATEGORIES = Object.freeze(
  ["security", "transactional", "learning", "social", "marketing"]);
/** Categories that bypass opt-out + quiet hours (still honour kill-switch). */
export const CRITICAL_CATEGORIES = Object.freeze(["security"]);

const PLACEHOLDER = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

export function placeholdersOf(text) {
  return [...new Set([...String(text).matchAll(PLACEHOLDER)].map((m) => m[1]))];
}

export function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

export function renderText(text, vars = {}, { html = false } = {}) {
  return String(text).replace(PLACEHOLDER, (_m, name) => {
    if (!(name in vars) || vars[name] === null || vars[name] === undefined)
      throw new NotificationError("MISSING_TEMPLATE_VAR",
        `template variable "${name}" is required`);
    const value = String(vars[name]);
    return html ? escapeHtml(value) : value;
  });
}

const FIELDS = ["subject", "body", "sms", "pushTitle", "pushBody"];

export class TemplateRegistry {
  #templates = new Map();

  register(template) {
    const { id, category = "transactional", locales } = template ?? {};
    if (!id || typeof id !== "string" || !/^[a-z][a-z0-9_]*$/.test(id))
      throw new NotificationError("INVALID_TEMPLATE", `bad template id: ${id}`);
    if (!CATEGORIES.includes(category))
      throw new NotificationError("INVALID_TEMPLATE", `bad category: ${category}`);
    if (this.#templates.has(id))
      throw new NotificationError("INVALID_TEMPLATE", `template already registered: ${id}`);
    for (const locale of LOCALES) {
      const entry = locales?.[locale];
      if (!entry || typeof entry.subject !== "string" || !entry.subject.trim()
          || typeof entry.body !== "string" || !entry.body.trim())
        throw new NotificationError("INVALID_TEMPLATE",
          `template ${id} must define subject+body for locale "${locale}"`);
    }
    // Placeholder parity across locales and channel variants.
    const reference = new Set(placeholdersOf(
      FIELDS.map((f) => locales.en[f] ?? "").join(" ")));
    for (const locale of LOCALES) {
      const vars = new Set(placeholdersOf(
        FIELDS.map((f) => locales[locale][f] ?? "").join(" ")));
      for (const v of reference)
        if (!vars.has(v))
          throw new NotificationError("INVALID_TEMPLATE",
            `template ${id} locale "${locale}" is missing {{${v}}}`);
      for (const v of vars)
        if (!reference.has(v))
          throw new NotificationError("INVALID_TEMPLATE",
            `template ${id} locale "${locale}" has extra {{${v}}}`);
    }
    const stored = Object.freeze({
      id, category,
      locales: Object.freeze(Object.fromEntries(
        LOCALES.map((l) => [l, Object.freeze({ ...locales[l] })]))),
      requiredVars: Object.freeze([...reference].sort()),
    });
    this.#templates.set(id, stored);
    return stored;
  }

  get(id) {
    const t = this.#templates.get(id);
    if (!t) throw new NotificationError("TEMPLATE_NOT_FOUND", `unknown template: ${id}`);
    return t;
  }

  has(id) { return this.#templates.has(id); }
  list() { return [...this.#templates.values()]; }

  /** Render every channel variant for one locale. Missing sms/push
   *  variants fall back to subject/body of the SAME locale only. */
  render(id, locale, vars = {}) {
    if (!LOCALES.includes(locale))
      throw new NotificationError("INVALID_LOCALE", `locale must be one of ${LOCALES.join("/")}`);
    const t = this.get(id);
    const entry = t.locales[locale];
    const subject = renderText(entry.subject, vars);
    const body = renderText(entry.body, vars);
    return {
      templateId: id, category: t.category, locale,
      subject, body,
      bodyHtml: renderText(entry.body, vars, { html: true }),
      sms: renderText(entry.sms ?? entry.body, vars),
      pushTitle: renderText(entry.pushTitle ?? entry.subject, vars),
      pushBody: renderText(entry.pushBody ?? entry.body, vars),
    };
  }
}

export function createDefaultTemplates() {
  const registry = new TemplateRegistry();
  registry.register({
    id: "welcome", category: "transactional",
    locales: {
      bn: { subject: "স্বাগতম, {{name}}!", body: "হ্যালো {{name}}, আপনার অ্যাকাউন্ট তৈরি হয়ে গেছে। এখন থেকে আপনি সব সেবা ব্যবহার করতে পারবেন।",
            sms: "স্বাগতম {{name}}! আপনার অ্যাকাউন্ট তৈরি।", pushTitle: "স্বাগতম, {{name}}!", pushBody: "আপনার অ্যাকাউন্ট তৈরি হয়ে গেছে।" },
      en: { subject: "Welcome, {{name}}!", body: "Hello {{name}}, your account is ready. You can now use every service.",
            sms: "Welcome {{name}}! Your account is ready.", pushTitle: "Welcome, {{name}}!", pushBody: "Your account is ready." },
    },
  });
  registry.register({
    id: "otp_code", category: "security",
    locales: {
      bn: { subject: "আপনার যাচাইকরণ কোড", body: "{{name}}, আপনার যাচাইকরণ কোড: {{code}}। কোডটি {{minutes}} মিনিট পর্যন্ত কার্যকর। কাউকে কোডটি দেবেন না।",
            sms: "আপনার কোড {{code}} ({{minutes}} মিনিট)। {{name}}, কাউকে দেবেন না।", pushTitle: "যাচাইকরণ কোড", pushBody: "{{name}}, আপনার কোড {{code}} ({{minutes}} মিনিট)।" },
      en: { subject: "Your verification code", body: "{{name}}, your verification code is {{code}}. It expires in {{minutes}} minutes. Never share it.",
            sms: "Your code {{code}} ({{minutes}} min). {{name}}, never share it.", pushTitle: "Verification code", pushBody: "{{name}}, your code is {{code}} ({{minutes}} min)." },
    },
  });
  registry.register({
    id: "password_reset", category: "security",
    locales: {
      bn: { subject: "পাসওয়ার্ড রিসেট করুন", body: "{{name}}, পাসওয়ার্ড রিসেট করতে এই লিংকে যান: {{link}}। লিংকটি {{minutes}} মিনিট পর্যন্ত কার্যকর। আপনি অনুরোধ না করে থাকলে এই বার্তা উপেক্ষা করুন।",
            sms: "{{name}}, পাসওয়ার্ড রিসেট: {{link}} ({{minutes}} মিনিট)", pushTitle: "পাসওয়ার্ড রিসেট", pushBody: "{{name}}, রিসেট লিংক পাঠানো হয়েছে ({{minutes}} মিনিট)। {{link}}" },
      en: { subject: "Reset your password", body: "{{name}}, reset your password here: {{link}}. The link expires in {{minutes}} minutes. Ignore this if you did not request it.",
            sms: "{{name}}, password reset: {{link}} ({{minutes}} min)", pushTitle: "Password reset", pushBody: "{{name}}, reset link sent ({{minutes}} min). {{link}}" },
    },
  });
  registry.register({
    id: "payment_receipt", category: "transactional",
    locales: {
      bn: { subject: "পেমেন্ট সফল: {{amount}} {{currency}}", body: "{{name}}, আপনার {{amount}} {{currency}} পেমেন্ট সফল হয়েছে। রসিদ নম্বর: {{receiptId}}।",
            sms: "{{name}}, পেমেন্ট সফল {{amount}} {{currency}}, রসিদ {{receiptId}}", pushTitle: "পেমেন্ট সফল", pushBody: "{{name}}, {{amount}} {{currency}} — রসিদ {{receiptId}}" },
      en: { subject: "Payment successful: {{amount}} {{currency}}", body: "{{name}}, your payment of {{amount}} {{currency}} succeeded. Receipt: {{receiptId}}.",
            sms: "{{name}}, payment ok {{amount}} {{currency}}, receipt {{receiptId}}", pushTitle: "Payment successful", pushBody: "{{name}}, {{amount}} {{currency}} — receipt {{receiptId}}" },
    },
  });
  // Wave 27: tenant invite. System-only template (the HTTP enqueue
  // route refuses it): the host enqueues it in_app-only under the
  // inviting tenant when TenantService creates an invite, so the
  // invitee learns about the invite without any mail claim. The
  // recipient is not a member of that tenant yet, which is why the
  // inbox has a narrow own-invite read exception (service.js).
  registry.register({
    id: "tenant_invite", category: "transactional",
    locales: {
      bn: { subject: "{{tenantName}}-এ যোগ দেওয়ার আমন্ত্রণ", body: "আপনাকে {{tenantName}} ({{tenantSlug}})-এ {{role}} ভূমিকায় যোগ দেওয়ার আমন্ত্রণ জানানো হয়েছে। আমন্ত্রণটি দেখতে, গ্রহণ বা প্রত্যাখ্যান করতে 'আমার আমন্ত্রণ' অংশে যান।",
            sms: "{{tenantName}} ({{tenantSlug}})-এ {{role}} ভূমিকায় আমন্ত্রণ। 'আমার আমন্ত্রণ' অংশে দেখুন।", pushTitle: "{{tenantName}}-এ আমন্ত্রণ", pushBody: "{{role}} ভূমিকায় যোগ দেওয়ার আমন্ত্রণ ({{tenantSlug}})।" },
      en: { subject: "Invitation to join {{tenantName}}", body: "You have been invited to join {{tenantName}} ({{tenantSlug}}) as {{role}}. Open 'My invites' to view, accept or decline the invitation.",
            sms: "Invitation to join {{tenantName}} ({{tenantSlug}}) as {{role}}. See 'My invites'.", pushTitle: "Invitation to {{tenantName}}", pushBody: "Invited to join as {{role}} ({{tenantSlug}})." },
    },
  });
  registry.register({
    id: "learning_reminder", category: "learning",
    locales: {
      bn: { subject: "আজকের পড়া বাকি আছে, {{name}}", body: "{{name}}, আজকের {{lesson}} পাঠটি এখনো শেষ হয়নি। মাত্র {{minutes}} মিনিটেই শেষ করা যাবে।",
            sms: "{{name}}, আজকের {{lesson}} পাঠ বাকি ({{minutes}} মিনিট)।", pushTitle: "পড়ার সময় হয়েছে", pushBody: "{{name}}, {{lesson}} পাঠটি {{minutes}} মিনিটে শেষ করুন।" },
      en: { subject: "Today's lesson is waiting, {{name}}", body: "{{name}}, today's {{lesson}} lesson is not finished yet. It takes only {{minutes}} minutes.",
            sms: "{{name}}, today's {{lesson}} lesson is waiting ({{minutes}} min).", pushTitle: "Time to learn", pushBody: "{{name}}, finish {{lesson}} in {{minutes}} minutes." },
    },
  });
  return registry;
}
