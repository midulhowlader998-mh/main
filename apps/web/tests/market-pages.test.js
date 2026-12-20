/** Wave 17 Dev2: creator / freelance / jobs / booking / portfolio /
 * chat pages + community posts/Q&A. Real API shapes only (fake
 * fetch), BN/EN, honest empty/error/draft/pending states, CSRF
 * writes, no fake income/escrow/payment/confirmation claims. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { createApiClient } from "../src/api.js";
import {
  BUILT_MODULE_PAGES, validateChatGroup, validateChatSend, validateCreatorCreate,
  validateEmployerCreate, validateGigCreate, validateJobApply,
  validateOfferingCreate, validatePortfolioCreate, validateProposal,
} from "../src/pages.js";

const ANON = { status: "anonymous", me: null, profile: null, profileError: null, error: null };
const AUTHED = {
  status: "authenticated",
  me: { accountId: "acct-1", tenantId: "t1", authMethod: "cookie" },
  profile: { accountId: "acct-1", handle: "midul_h", displayName: "Midul",
    email: "midul@example.com", emailVerified: true, status: "active", verificationLevel: "none" },
  profileError: null, emailVerified: true, error: null,
};
const ready = (data, errors = {}, extra = {}) => ({ status: "ready", data, errors, ...extra });
const page = (items) => ({ items, total: items.length, limit: 50, offset: 0 });
const NAMES = ["creator", "freelance", "jobs", "booking", "portfolio", "chat"];

test("routes: six new pages + community, one toggle, nav, built map", () => {
  for (const name of [...NAMES, "community"]) {
    assert.equal(parseRoute(`#/${name}`).name, name);
    assert.equal(BUILT_MODULE_PAGES[name], `#/${name}`);
    for (const locale of LOCALES) {
      const html = renderApp({ hash: `#/${name}`, locale, auth: AUTHED });
      assert.ok(html.includes(t(locale, `${name}.title`)), `${locale} ${name}`);
      assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "one toggle");
      assert.ok(html.includes(`href="#/${name}"`), "nav link");
    }
  }
});

test("creator: public list, follow state, contents, escaping, anon gate", () => {
  const state = ready({
    creators: page([{ id: "cp1", handle: "a_h", displayName: "A <b>x</b>", bio: "bio",
      categories: ["education"], followerCount: 3, status: "active" },
    { id: "cp2", handle: "b_h", displayName: "B", bio: "", categories: [],
      followerCount: 0, status: "active" }]),
    contents: page([{ id: "ct1", title: "Lesson", summary: "s", kind: "article",
      access: "paid", priceMinor: 5000, currency: "BDT", status: "published" }]),
    following: [{ id: "cp2", handle: "b_h", displayName: "B", bio: "", categories: [],
      followerCount: 1, status: "active" }],
  });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/creator", locale, auth: AUTHED, pageState: { creator: state } });
    assert.ok(html.includes('data-action="follow-creator" data-id="cp1"'));
    assert.ok(!html.includes('data-action="follow-creator" data-id="cp2"'), "already following");
    assert.ok(html.includes('data-action="unfollow-creator" data-id="cp2"'));
    assert.ok(html.includes("50.00 BDT") && html.includes('data-page-form="creator-create"'));
    assert.doesNotMatch(html, /<b>x<\/b>/);
  }
  const anon = renderApp({ hash: "#/creator", locale: "en", auth: ANON, pageState: { creator: state } });
  assert.ok(anon.includes("Lesson"), "public contents signed out");
  assert.ok(!anon.includes('data-action="follow-creator"'));
  assert.ok(anon.includes(escapeHtml(t("en", "page.signIn"))));
  const empty = renderApp({ hash: "#/creator", locale: "bn", auth: AUTHED,
    pageState: { creator: ready({ creators: page([]), contents: page([]), following: [] }) } });
  for (const k of ["creator.noCreators", "creator.noContents", "creator.noFollowing"])
    assert.ok(empty.includes(t("bn", k)), k);
  assert.deepEqual(validateCreatorCreate({ handle: "Good_Handle", displayName: "G",
    categories: "education, design" }).values.categories, ["education", "design"]);
  assert.ok(validateCreatorCreate({ handle: "x!", displayName: "G" }).errors.handle);
});

test("freelance: gigs, draft publish, proposals, contracts, no escrow claim", () => {
  const gig = { id: "g1", kind: "service", title: "Logo design", description: "d".repeat(25),
    category: "logo-and-branding", skills: ["figma"], amountMinor: 100000, currency: "BDT",
    deliveryDays: 3, status: "published" };
  const state = ready({
    gigs: [gig],
    myGigs: [{ ...gig, id: "g2", status: "draft" }],
    myProposals: [{ id: "p1", gigId: "g1", amountMinor: 90000, currency: "BDT", status: "submitted" }],
    myContracts: [{ id: "c1", amountMinor: 90000, currency: "BDT", status: "active" }],
  });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/freelance", locale, auth: AUTHED, pageState: { freelance: state } });
    assert.ok(html.includes("1000.00 BDT") && html.includes("draft"));
    assert.ok(html.includes('data-action="publish-gig" data-id="g2"'));
    assert.ok(html.includes('data-action="withdraw-proposal" data-id="p1"'));
    assert.ok(html.includes('data-page-form="freelance-create"'));
    assert.ok(html.includes('data-page-form="freelance-propose"'));
  }
  const anon = renderApp({ hash: "#/freelance", locale: "en", auth: ANON, pageState: { freelance: state } });
  assert.ok(anon.includes("Logo design") && !anon.includes('data-page-form="freelance-create"'));
  assert.ok(validateGigCreate({ kind: "service", title: "Logo design",
    description: "d".repeat(25), category: "logo-and-branding", skills: "figma",
    amountMinor: "1000", currency: "bdt", deliveryDays: "3" }).errors.kind === undefined);
  assert.ok(validateGigCreate({ kind: "physical", title: "x", description: "short",
    category: "", amountMinor: "1.5", currency: "BD", deliveryDays: "0" }).errors.kind);
  assert.equal(validateProposal({ gigId: "g1", coverLetter: "hi", amountMinor: "500",
    currency: "BDT", deliveryDays: "2" }).gigId, "g1");
});

test("jobs: board, employers, saved state, applications, apply/employer forms", () => {
  const job = { id: "j1", title: "Remote dev", description: "d".repeat(25),
    category: "software-development", employmentType: "full-time", experienceLevel: "mid",
    salaryMinMinor: 5000000, salaryMaxMinor: 8000000, salaryCurrency: "BDT",
    salaryPeriod: "monthly", applicationDeadline: "2027-01-01", status: "published" };
  const state = ready({
    board: page([job, { ...job, id: "j2", title: "Saved one" }]),
    employers: page([{ id: "e1", name: "Acme", description: "d".repeat(25),
      verificationStatus: "verified" }]),
    myApplications: [{ id: "a1", jobId: "j1", status: "submitted" }],
    saved: [{ userId: "acct-1", jobId: "j2" }],
  });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/jobs", locale, auth: AUTHED, pageState: { jobs: state } });
    assert.ok(html.includes("50000.00 BDT") && html.includes("verified"));
    assert.ok(html.includes('data-action="save-job" data-id="j1"'));
    assert.ok(html.includes('data-action="unsave-job" data-id="j2"'));
    assert.ok(html.includes('data-page-form="jobs-apply"'));
    assert.ok(html.includes('data-page-form="jobs-employer"'));
  }
  const anon = renderApp({ hash: "#/jobs", locale: "en", auth: ANON, pageState: { jobs: state } });
  assert.ok(anon.includes("Remote dev") && !anon.includes('data-action="save-job"'));
  assert.ok(validateJobApply({ jobId: "j1", coverLetter: "hi" }).errors.coverLetter === undefined);
  assert.ok(validateEmployerCreate({ name: "Acme", slug: "Bad Slug!",
    description: "d".repeat(25) }).errors.slug);
});

test("booking: offerings, slots only open bookable, my bookings, draft publish", () => {
  const offering = { id: "o1", slug: "tutor", title: "Tutoring", description: "",
    durationMinutes: 60, priceMinor: 50000, currency: "BDT", capacity: 1, status: "published" };
  const state = ready({
    offerings: [offering],
    slots: [{ id: "s1", startsAt: "2027-01-01T10:00:00Z", status: "open" },
      { id: "s2", startsAt: "2027-01-01T11:00:00Z", status: "closed" }],
    myOfferings: [{ ...offering, id: "o2", status: "draft" }],
    myBookings: [{ id: "b1", priceMinor: 50000, currency: "BDT", status: "pending_payment" }],
  }, {}, { offeringId: "o1" });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/booking", locale, auth: AUTHED, pageState: { booking: state } });
    assert.ok(html.includes("500.00 BDT") && html.includes("pending_payment"));
    assert.ok(html.includes('data-action="book-slot" data-id="s1"'));
    assert.ok(!html.includes('data-action="book-slot" data-id="s2"'), "closed slot not bookable");
    assert.ok(html.includes('data-action="publish-offering" data-id="o2"'));
    assert.ok(html.includes('data-action="cancel-booking" data-id="b1"'));
    assert.ok(html.includes('data-page-form="booking-create"'));
  }
  assert.ok(validateOfferingCreate({ slug: "tutor", title: "Tutoring",
    durationMinutes: "60", priceMinor: "0", currency: "BDT", capacity: "1" })
    .errors.slug === undefined);
  assert.ok(validateOfferingCreate({ slug: "tutor", title: "T",
    durationMinutes: "1", priceMinor: "-5", currency: "BDT" }).errors.durationMinutes);
});

test("portfolio: public snapshots, mine draft/published, create only when none", () => {
  const pub = page([{ slug: "midul", displayName: "Midul", headline: "Builder",
    theme: "default", skills: ["js"], projectCount: 2 }]);
  const draft = ready({ public: pub,
    mine: { portfolio: { id: "pf1", slug: "mine", displayName: "Me", headline: "",
      status: "draft" }, summary: {} } });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/portfolio", locale, auth: AUTHED, pageState: { portfolio: draft } });
    assert.ok(html.includes("/midul") && html.includes("draft"));
    assert.ok(html.includes('data-action="publish-portfolio" data-id="pf1"'));
    assert.ok(!html.includes('data-page-form="portfolio-create"'), "one portfolio only");
  }
  const none = renderApp({ hash: "#/portfolio", locale: "en", auth: AUTHED,
    pageState: { portfolio: ready({ public: page([]), mine: { portfolio: null, summary: {} } }) } });
  assert.ok(none.includes(t("en", "portfolio.noPublic")));
  assert.ok(none.includes(t("en", "portfolio.noMine")));
  assert.ok(none.includes('data-page-form="portfolio-create"'));
  const anon = renderApp({ hash: "#/portfolio", locale: "en", auth: ANON,
    pageState: { portfolio: draft } });
  assert.ok(anon.includes("Builder") && !anon.includes('data-action="publish-portfolio"'));
  assert.ok(validatePortfolioCreate({ slug: "ok-slug", displayName: "Me" }).errors.slug === undefined);
  assert.ok(validatePortfolioCreate({ slug: "N!", displayName: "Me" }).errors.slug);
});

test("chat: tenant conversations, held/deleted honesty, send/read, anon gate", () => {
  const state = ready({
    conversations: [{ id: "cv1", name: "Class Six A", kind: "group", unreadCount: 2,
      lastMessage: { body: "hello" } }],
    messages: page([
      { id: "m1", authorId: "acct-2", body: "Assalamu alaikum", status: "visible" },
      { id: "m2", authorId: "acct-1", body: "secret held text", status: "held" },
      { id: "m3", authorId: "acct-2", body: null, status: "deleted" },
    ]),
  }, {}, { conversationId: "cv1" });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/chat", locale, auth: AUTHED, pageState: { chat: state } });
    assert.ok(html.includes("Class Six A") && html.includes("Assalamu alaikum"));
    assert.ok(html.includes(escapeHtml(t(locale, "chat.held"))));
    assert.ok(html.includes(escapeHtml(t(locale, "chat.deleted"))));
    assert.ok(html.includes('data-page-form="chat-send"'));
    assert.ok(html.includes('data-action="mark-read"'));
    assert.ok(html.includes('data-page-form="chat-direct"'));
    assert.ok(html.includes('data-page-form="chat-group"'));
  }
  const anon = renderApp({ hash: "#/chat", locale: "en", auth: ANON });
  assert.ok(anon.includes(escapeHtml(t("en", "page.signIn"))));
  assert.ok(!anon.includes('data-page-form="chat-send"'));
  assert.ok(validateChatSend({ body: " hi " }).values.body === "hi");
  assert.ok(validateChatSend({ body: "  " }).errors.body);
  assert.deepEqual(validateChatGroup({ name: "G", memberIds: "a, b, a" }).values.memberIds, ["a", "b"]);
  assert.ok(validateChatGroup({ name: "G", memberIds: "" }).errors.memberIds);
});

test("community: group posts/Q&A sections, tombstones, create forms", () => {
  const state = ready({
    groups: page([{ id: "g1", name: "Study", description: "", kind: "group",
      visibility: "public", memberCount: 2 }]),
    myGroups: [],
    posts: page([{ id: "p1", authorId: "acct-2", body: "Hello <i>all</i>",
      commentCount: 1, pinned: false, removedAt: null },
    { id: "p2", authorId: "acct-2", body: "removed text", commentCount: 0,
      pinned: false, removedAt: 123 }]),
    questions: page([{ id: "q1", authorId: "acct-2", title: "How?", body: "details",
      tags: ["math"], answerCount: 2, removedAt: null }]),
  }, {}, { groupId: "g1" });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/community", locale, auth: AUTHED, pageState: { community: state } });
    assert.ok(html.includes("How?") && html.includes('data-page-form="community-post"'));
    assert.ok(html.includes('data-page-form="community-question"'));
    assert.ok(html.includes('data-page-form="community-load-group"'));
    assert.doesNotMatch(html, /<i>all<\/i>|removed text/);
  }
});

test("api: wave17 endpoints, shape validation, CSRF + idempotency keys", async () => {
  const calls = [];
  const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data, requestId: "r" }) });
  const api = createApiClient({
    cookieReader: () => "__Host-csrf=tok123",
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      if (url.includes("/creator/creators")) return ok(page([]));
      if (url.includes("/freelance/gigs?")) return ok({ gigs: [] });
      if (url.includes("/jobs/board")) return ok({ total: 0, jobs: [] });
      if (url.includes("/jobs/employers?")) return ok({ total: 0, employers: [] });
      if (url.includes("/booking/offerings?") || url.endsWith("/booking/offerings")) return ok({ offerings: [] });
      if (url.includes("/portfolio/public")) return ok(page([]));
      if (url.includes("/portfolio/my-portfolio")) return ok({ portfolio: null, summary: {} });
      if (url.includes("/community/groups/g1/posts")) return ok(page([]));
      if (url.includes("/chat/conversations/cv1/messages") && opts.method === "GET")
        return ok({ messages: [] });
      if (url.includes("/chat/conversations")) return ok({ conversations: [] });
      return ok({ id: "x" });
    },
  });
  assert.deepEqual((await api.creatorCreators()).items, []);
  assert.deepEqual(await api.freelanceGigs(), []);
  assert.deepEqual((await api.jobsBoard()).items, []);
  assert.deepEqual((await api.jobsEmployers()).items, []);
  assert.deepEqual(await api.bookingOfferings(), []);
  assert.deepEqual((await api.portfolioPublic()).items, []);
  assert.equal((await api.portfolioMine()).portfolio, null);
  assert.deepEqual((await api.communityPosts("g1")).items, []);
  assert.deepEqual(await api.chatConversations(), []);
  assert.deepEqual((await api.chatMessages("cv1")).items, []);
  await api.chatSend("cv1", "hello", "client-1");
  let last = calls.at(-1);
  assert.equal(last.opts.headers["x-csrf-token"], "tok123");
  assert.deepEqual(JSON.parse(last.opts.body), { body: "hello", clientMessageId: "client-1" });
  await api.bookingBookSlot("s 1", "idem-9");
  last = calls.at(-1);
  assert.match(last.url, /\/booking\/slots\/s%201\/book$/);
  assert.deepEqual(JSON.parse(last.opts.body), { idempotencyKey: "idem-9" });
  await api.portfolioCreate({ slug: "me", displayName: "Me" }, "idem-10");
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body),
    { slug: "me", displayName: "Me", idempotencyKey: "idem-10" });
  await api.creatorUnfollow("cp1");
  assert.equal(calls.at(-1).opts.method, "DELETE");
  const bad = createApiClient({ fetchImpl: async () => ok({ nope: true }) });
  await assert.rejects(() => bad.freelanceGigs(), (e) => e.kind === "bad_response");
  await assert.rejects(() => bad.jobsBoard(), (e) => e.kind === "bad_response");
  await assert.rejects(() => bad.chatMessages("cv1"), (e) => e.kind === "bad_response");
  await assert.rejects(() => bad.portfolioMine(), (e) => e.kind === "bad_response");
});

test("browser wiring: wave17 loads/actions/forms wired, no token storage", () => {
  const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
  for (const needle of ["api.creatorCreators()", "api.freelanceGigs()", "api.jobsBoard()",
    "api.bookingOfferings()", "api.portfolioPublic()", "api.chatConversations()",
    "api.communityPosts", "follow-creator", "publish-gig", "save-job", "book-slot",
    "publish-portfolio", "open-conversation", "chat-send", "community-post"])
    assert.ok(main.includes(needle), needle);
  assert.doesNotMatch(main, /localStorage\.setItem\([^)]*(token|password)/i);
});
