/**
 * Catalog: field types, block types and site templates.
 * Digital-only by construction: there is deliberately no template, content
 * type or block for physical goods, real estate, restaurants, hotels,
 * dating, gambling or a public social feed. Commerce-ish templates
 * (classified-digital, digital-store, booking, jobs, directory, online-event)
 * only model digital delivery / online services, enforced again in
 * validation.js + store.js for user-defined types.
 */
export const FIELD_TYPES = Object.freeze([
  "text", "textarea", "richtext", "number", "integer", "boolean", "date",
  "datetime", "url", "email", "select", "multiselect", "image", "file",
  "relation", "money", "rating", "color",
]);
export const BLOCK_TYPES = Object.freeze([
  "hero", "heading", "paragraph", "image", "gallery", "video-embed", "cta",
  "features", "pricing", "testimonial", "faq", "form", "content-list",
  "podcast-player", "booking-widget", "membership-gate", "helpdesk-search",
  "wiki-nav", "job-list", "directory-search", "classified-list", "divider",
  "spacer", "columns", "quote", "code", "table", "countdown", "stats",
  "team", "download", "embed", "logo-cloud", "contact-card",
]);
/** Kinds this platform will never instantiate (explicit, not free-text policing). */
export const FORBIDDEN_KINDS = Object.freeze(new Set([
  "physical-goods", "physical-store", "ecommerce-physical", "real-estate",
  "property", "restaurant", "food-delivery", "hotel", "travel-booking",
  "dating", "gambling", "casino", "betting", "social-feed", "social-network",
  "classified-physical", "vehicle-sales",
]));
export const DIGITAL_DELIVERY_TYPES = Object.freeze([
  "download", "license-key", "online-access", "online-service", "subscription", "streaming",
]);
export const FORBIDDEN_FULFILMENT = Object.freeze(new Set([
  "shipping", "courier", "pickup", "in-store", "cash-on-delivery", "physical", "onsite", "in-person",
]));
export const SITE_ROLES = Object.freeze(["owner", "admin", "editor", "author", "viewer"]);
export const ENTRY_STATUSES = Object.freeze(["draft", "in_review", "scheduled", "published", "archived"]);
export const VISIBILITIES = Object.freeze(["public", "members", "private"]);

const f = (slug, type, over = {}) => ({ slug, label: slug.replaceAll("-", " "), type, required: false, ...over });
const ct = (slug, label, fields = [], over = {}) => ({ slug, label, fields, taxonomies: [], ...over });
const tax = (slug, label, hierarchical = false) => ({ slug, label, hierarchical });
const page = (slug, title, blocks, over = {}) => ({ slug, title, blocks, ...over });
const hero = (heading, subheading) => ({ type: "hero", props: { heading, subheading } });
const list = (contentType, limit = 10) => ({ type: "content-list", props: { contentType, limit } });

const deliveryField = () => f("delivery-type", "select", { required: true, options: [...DIGITAL_DELIVERY_TYPES] });
const priceFields = () => [f("price", "money", { required: true })];

export const SITE_TEMPLATES = Object.freeze([
  { kind: "blog", label: "Blog", description: "Articles with categories and tags.",
    taxonomies: [tax("category", "Categories", true), tax("tag", "Tags")],
    contentTypes: [ct("post", "Post", [f("excerpt", "textarea", { maxLength: 300 }), f("cover", "image"), f("body", "richtext", { required: true })], { taxonomies: ["category", "tag"] })],
    pages: [page("home", "Home", [hero("My blog", "Notes and articles"), list("post")], { homepage: true }),
            page("about", "About", [{ type: "heading", props: { text: "About", level: 1 } }, { type: "paragraph", props: { text: "Write about yourself here." } }])] },
  { kind: "portfolio", label: "Portfolio", description: "Digital work showcase.",
    taxonomies: [tax("skill", "Skills")],
    contentTypes: [ct("project", "Project", [f("summary", "textarea", { required: true, maxLength: 500 }), f("cover", "image"), f("live-url", "url"), f("year", "integer", { min: 1990, max: 2100 })], { taxonomies: ["skill"] })],
    pages: [page("home", "Home", [hero("Portfolio", "Selected digital work"), list("project")], { homepage: true })] },
  { kind: "company", label: "Company", description: "Digital company / agency site.",
    taxonomies: [tax("service-area", "Service areas")],
    contentTypes: [
      ct("service", "Service", [f("summary", "textarea", { required: true }), f("delivery-type", "select", { required: true, options: ["online-service", "online-access", "subscription"] })], { taxonomies: ["service-area"] }),
      ct("case-study", "Case study", [f("summary", "textarea", { required: true }), f("cover", "image")])],
    pages: [page("home", "Home", [hero("We build digital products", "Online services, end to end"),
      { type: "features", props: { items: [{ title: "Remote-first", text: "Delivered entirely online." }] } }, list("service")], { homepage: true }),
      page("contact", "Contact", [{ type: "form", props: { formKind: "contact", fields: ["name", "email", "message"] } }])] },
  { kind: "landing-page", label: "Landing page", description: "Single digital offer page.",
    taxonomies: [],
    contentTypes: [ct("offer", "Offer", [f("summary", "textarea", { required: true }), ...priceFields(), deliveryField()])],
    pages: [page("home", "Home", [hero("One clear offer", "Digital delivery, no shipping"),
      { type: "pricing", props: { plans: [{ name: "Starter", priceMinor: 0, currency: "USD", features: ["Online access"] }] } },
      { type: "faq", props: { items: [{ question: "How is it delivered?", answer: "Online, immediately after signup." }] } },
      { type: "form", props: { formKind: "lead", fields: ["name", "email"] } }], { homepage: true })] },
  { kind: "jobs", label: "Remote jobs board", description: "Remote / online jobs only.",
    taxonomies: [tax("job-category", "Job categories", true), tax("skill", "Skills")],
    contentTypes: [ct("job", "Job", [
      f("company", "text", { required: true }), f("location-type", "select", { required: true, options: ["remote", "online"] }),
      f("employment-type", "select", { required: true, options: ["full-time", "part-time", "contract", "freelance"] }),
      f("description", "richtext", { required: true }), f("apply-url", "url", { required: true }),
      f("salary-min", "money"), f("deadline", "date")], { taxonomies: ["job-category", "skill"] })],
    pages: [page("home", "Home", [hero("Remote jobs", "Work from anywhere"), { type: "job-list", props: { limit: 20 } }], { homepage: true })] },
  { kind: "directory", label: "Online services directory", description: "Directory of online/digital services and professionals.",
    taxonomies: [tax("directory-category", "Categories", true)],
    contentTypes: [ct("listing", "Listing", [
      f("summary", "textarea", { required: true }), f("service-mode", "select", { required: true, options: ["online", "remote"] }),
      f("website", "url"), f("contact-email", "email"), f("rating", "rating")], { taxonomies: ["directory-category"] })],
    pages: [page("home", "Home", [hero("Directory", "Find online services"), { type: "directory-search", props: { limit: 20 } }], { homepage: true })] },
  { kind: "classified-digital", label: "Digital classifieds", description: "Classified ads for digital items/services only — no physical goods.",
    taxonomies: [tax("classified-category", "Categories", true)],
    contentTypes: [ct("classified", "Classified", [
      f("description", "textarea", { required: true }), ...priceFields(), deliveryField(),
      f("contact-email", "email", { required: true }), f("expires-at", "datetime")],
      { taxonomies: ["classified-category"], requiresDigitalDelivery: true })],
    pages: [page("home", "Home", [hero("Digital classifieds", "Downloads, licences and online services"), { type: "classified-list", props: { limit: 20 } }], { homepage: true })] },
  { kind: "booking", label: "Online booking", description: "Book online sessions/consultations/classes only.",
    taxonomies: [tax("service-category", "Categories")],
    contentTypes: [ct("bookable-service", "Bookable service", [
      f("summary", "textarea", { required: true }), f("service-mode", "select", { required: true, options: ["online"] }),
      f("duration-minutes", "integer", { required: true, min: 5, max: 480 }), ...priceFields()], { taxonomies: ["service-category"] })],
    pages: [page("home", "Home", [hero("Book an online session", "Video call, from anywhere"), list("bookable-service"),
      { type: "booking-widget", props: { serviceMode: "online" } }], { homepage: true })] },
  { kind: "membership", label: "Membership", description: "Paid/free member-only digital content.",
    taxonomies: [tax("topic", "Topics")],
    contentTypes: [
      ct("member-content", "Member content", [f("body", "richtext", { required: true }), f("plan-slug", "text", { required: true })], { taxonomies: ["topic"] }),
      ct("plan", "Plan", [...priceFields(), f("billing-period", "select", { required: true, options: ["monthly", "yearly", "lifetime"] }), deliveryField()])],
    pages: [page("home", "Home", [hero("Membership", "Member-only digital content"),
      { type: "pricing", props: { plans: [{ name: "Member", priceMinor: 999, currency: "USD", features: ["All member content"] }] } },
      { type: "membership-gate", props: { planSlug: "member", teaser: "Join to read everything." } }], { homepage: true })] },
  { kind: "podcast", label: "Podcast", description: "Audio episodes and show notes.",
    taxonomies: [tax("season", "Seasons"), tax("topic", "Topics")],
    contentTypes: [ct("episode", "Episode", [
      f("audio-url", "url", { required: true }), f("duration-seconds", "integer", { min: 1 }),
      f("show-notes", "richtext"), f("published-on", "date")], { taxonomies: ["season", "topic"] })],
    pages: [page("home", "Home", [hero("Podcast", "Listen online"), list("episode")], { homepage: true })] },
  { kind: "wiki", label: "Wiki / knowledge base", description: "Hierarchical articles.",
    taxonomies: [tax("wiki-section", "Sections", true)],
    contentTypes: [ct("article", "Article", [f("body", "richtext", { required: true }), f("summary", "textarea", { maxLength: 300 })],
      { taxonomies: ["wiki-section"], hierarchical: true })],
    pages: [page("home", "Home", [hero("Knowledge base", "Search or browse"), { type: "wiki-nav", props: {} }, list("article")], { homepage: true })] },
  { kind: "helpdesk", label: "Helpdesk", description: "Help articles and support request form.",
    taxonomies: [tax("help-category", "Categories", true)],
    contentTypes: [ct("help-article", "Help article", [f("body", "richtext", { required: true }), f("summary", "textarea", { maxLength: 300 })], { taxonomies: ["help-category"] })],
    pages: [page("home", "Home", [hero("Help centre", "Find an answer"), { type: "helpdesk-search", props: {} }, list("help-article")], { homepage: true }),
            page("support", "Support", [{ type: "form", props: { formKind: "support", fields: ["name", "email", "subject", "message"] } }])] },
  { kind: "newsletter", label: "Newsletter", description: "Email newsletter issues + signup.",
    taxonomies: [tax("topic", "Topics")],
    contentTypes: [ct("issue", "Issue", [f("body", "richtext", { required: true }), f("sent-on", "date")], { taxonomies: ["topic"] })],
    pages: [page("home", "Home", [hero("Newsletter", "One useful email, regularly"),
      { type: "form", props: { formKind: "newsletter", fields: ["email"] } }, list("issue")], { homepage: true })] },
  { kind: "digital-store", label: "Digital store", description: "Digital products only: downloads, licences, access, subscriptions.",
    taxonomies: [tax("product-category", "Categories", true)],
    contentTypes: [ct("digital-product", "Digital product", [
      f("description", "richtext", { required: true }), f("cover", "image"), ...priceFields(), deliveryField()],
      { taxonomies: ["product-category"], requiresDigitalDelivery: true })],
    pages: [page("home", "Home", [hero("Digital store", "Instant online delivery"), list("digital-product")], { homepage: true })] },
  { kind: "online-event", label: "Online event", description: "Webinars and online events only.",
    taxonomies: [tax("event-topic", "Topics")],
    contentTypes: [ct("event", "Event", [
      f("summary", "textarea", { required: true }), f("event-mode", "select", { required: true, options: ["online"] }),
      f("starts-at", "datetime", { required: true }), f("join-url", "url"), ...priceFields()], { taxonomies: ["event-topic"] })],
    pages: [page("home", "Home", [hero("Online events", "Join from anywhere"), list("event")], { homepage: true })] },
  { kind: "documentation", label: "Documentation", description: "Product/API docs with versioned guides.",
    taxonomies: [tax("doc-section", "Sections", true), tax("version", "Versions")],
    contentTypes: [ct("guide", "Guide", [f("body", "richtext", { required: true }), f("summary", "textarea", { maxLength: 300 })],
      { taxonomies: ["doc-section", "version"], hierarchical: true })],
    pages: [page("home", "Home", [hero("Documentation", "Guides and references"), { type: "wiki-nav", props: {} }, list("guide")], { homepage: true })] },
]);

export const TEMPLATE_KINDS = Object.freeze(SITE_TEMPLATES.map((t) => t.kind));
export function getTemplate(kind) {
  const t = SITE_TEMPLATES.find((x) => x.kind === kind);
  return t ? structuredClone(t) : null;
}
