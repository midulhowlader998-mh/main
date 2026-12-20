// Digital product listings: draft -> in_review -> published, with
// reject / suspend / archive. Only the seller edits; only platform review
// publishes. Archiving never revokes a buyer's entitlement (see orders.ts).

import {
  fail,
  optionalText,
  paginate,
  requireBps,
  requireCurrency,
  requireMinorUnits,
  requireNonEmpty,
  slugify,
  type Page,
} from "./errors.ts";
import type { Deps } from "./store.ts";
import { DIGITAL_CATEGORIES, type DigitalCategory, type Listing } from "./types.ts";

export interface CreateListingInput {
  title: string;
  description?: string;
  category: string;
  priceMinor: number;
  currency: string;
  affiliateBps?: number;
}

function requireCategory(value: unknown): DigitalCategory {
  if (typeof value !== "string" || !(DIGITAL_CATEGORIES as readonly string[]).includes(value)) {
    fail(
      "VALIDATION",
      `category must be a digital category: ${DIGITAL_CATEGORIES.join(", ")}`,
      "বিভাগ ডিজিটাল পণ্যের হতে হবে; শারীরিক পণ্য এখানে বিক্রি হয় না",
    );
  }
  return value as DigitalCategory;
}

function uniqueSlug(deps: Deps, title: string, id: string): string {
  const base = slugify(title) || `listing-${id.slice(0, 8)}`;
  const taken = new Set([...deps.store.listings.values()].map((l) => l.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export function createListing(deps: Deps, sellerId: string, input: CreateListingInput): Listing {
  requireNonEmpty(sellerId, "sellerId", 128);
  const title = requireNonEmpty(input?.title, "title", 160);
  const id = deps.newId();
  const now = deps.now();
  const listing: Listing = {
    id,
    sellerId,
    slug: uniqueSlug(deps, title, id),
    title,
    description: optionalText(input?.description, "description", 10_000),
    category: requireCategory(input?.category),
    priceMinor: requireMinorUnits(input?.priceMinor, "priceMinor", { min: 0 }),
    currency: requireCurrency(input?.currency),
    affiliateBps: input?.affiliateBps === undefined ? 0 : requireBps(input.affiliateBps, "affiliateBps"),
    status: "draft",
    reviewNote: "",
    ratingCount: 0,
    ratingAverage: 0,
    createdAt: now,
    updatedAt: now,
    publishedAt: null,
  };
  if (deps.config.platformFeeBps + listing.affiliateBps > 10_000) {
    fail("VALIDATION", "platform fee + affiliate commission cannot exceed 100%", "প্ল্যাটফর্ম ফি ও অ্যাফিলিয়েট কমিশন মিলে ১০০%-এর বেশি হতে পারে না");
  }
  deps.store.listings.set(id, listing);
  return listing;
}

export function getListing(deps: Deps, listingId: string): Listing {
  const listing = deps.store.listings.get(listingId);
  if (!listing) fail("NOT_FOUND", "listing not found", "পণ্য পাওয়া যায়নি");
  return listing as Listing;
}

export function getListingBySlug(deps: Deps, slug: string): Listing {
  const listing = [...deps.store.listings.values()].find((l) => l.slug === slug);
  if (!listing) fail("NOT_FOUND", "listing not found", "পণ্য পাওয়া যায়নি");
  return listing as Listing;
}

export interface UpdateListingInput {
  title?: string;
  description?: string;
  priceMinor?: number;
  affiliateBps?: number;
}

/** Slug and currency are immutable. Price edits affect future orders only (orders snapshot). */
export function updateListing(deps: Deps, sellerId: string, listingId: string, input: UpdateListingInput): Listing {
  const listing = getListing(deps, listingId);
  if (listing.sellerId !== sellerId) fail("FORBIDDEN", "only the seller can edit this listing", "শুধু বিক্রেতাই এই পণ্য বদলাতে পারবেন");
  if (listing.status === "archived" || listing.status === "suspended") {
    fail("INVALID_STATE", `a ${listing.status} listing cannot be edited`, "এই অবস্থায় পণ্য বদলানো যায় না");
  }
  if (input.title !== undefined) listing.title = requireNonEmpty(input.title, "title", 160);
  if (input.description !== undefined) listing.description = optionalText(input.description, "description", 10_000);
  if (input.priceMinor !== undefined) listing.priceMinor = requireMinorUnits(input.priceMinor, "priceMinor", { min: 0 });
  if (input.affiliateBps !== undefined) {
    listing.affiliateBps = requireBps(input.affiliateBps, "affiliateBps");
    if (deps.config.platformFeeBps + listing.affiliateBps > 10_000) {
      fail("VALIDATION", "platform fee + affiliate commission cannot exceed 100%", "প্ল্যাটফর্ম ফি ও অ্যাফিলিয়েট কমিশন মিলে ১০০%-এর বেশি হতে পারে না");
    }
  }
  listing.updatedAt = deps.now();
  return listing;
}

export function submitForReview(deps: Deps, sellerId: string, listingId: string): Listing {
  const listing = getListing(deps, listingId);
  if (listing.sellerId !== sellerId) fail("FORBIDDEN", "only the seller can submit this listing", "শুধু বিক্রেতাই জমা দিতে পারবেন");
  if (listing.status !== "draft" && listing.status !== "rejected") {
    fail("INVALID_STATE", `a ${listing.status} listing cannot be submitted for review`, "এই অবস্থা থেকে পর্যালোচনায় পাঠানো যায় না");
  }
  if (listing.description.trim().length < 20) {
    fail("VALIDATION", "description must be at least 20 characters before review", "পর্যালোচনার আগে বিবরণ কমপক্ষে ২০ অক্ষরের হতে হবে");
  }
  listing.status = "in_review";
  listing.reviewNote = "";
  listing.updatedAt = deps.now();
  return listing;
}

/** Platform review. `reviewerId` is the platform actor; a seller cannot review their own listing. */
export function reviewListing(
  deps: Deps,
  reviewerId: string,
  listingId: string,
  decision: "approve" | "reject",
  note = "",
): Listing {
  const listing = getListing(deps, listingId);
  if (listing.sellerId === reviewerId) {
    fail("FORBIDDEN", "a seller cannot review their own listing", "বিক্রেতা নিজের পণ্য নিজে পর্যালোচনা করতে পারবেন না");
  }
  if (listing.status !== "in_review") {
    fail("INVALID_STATE", `a ${listing.status} listing is not awaiting review`, "এই পণ্য পর্যালোচনার অপেক্ষায় নেই");
  }
  if (decision === "reject" && note.trim().length === 0) {
    fail("VALIDATION", "a rejection must include a reason the seller can act on", "প্রত্যাখ্যানের কারণ লিখতে হবে");
  }
  listing.status = decision === "approve" ? "published" : "rejected";
  listing.reviewNote = note.trim();
  listing.updatedAt = deps.now();
  if (decision === "approve" && listing.publishedAt === null) listing.publishedAt = deps.now();
  return listing;
}

export function suspendListing(deps: Deps, actorId: string, listingId: string, reason: string): Listing {
  const listing = getListing(deps, listingId);
  if (listing.sellerId === actorId) fail("FORBIDDEN", "suspension is a platform action", "স্থগিত করা প্ল্যাটফর্মের কাজ");
  if (listing.status !== "published") fail("INVALID_STATE", "only a published listing can be suspended", "শুধু প্রকাশিত পণ্য স্থগিত করা যায়");
  listing.status = "suspended";
  listing.reviewNote = requireNonEmpty(reason, "reason", 500);
  listing.updatedAt = deps.now();
  return listing;
}

export function reinstateListing(deps: Deps, actorId: string, listingId: string): Listing {
  const listing = getListing(deps, listingId);
  if (listing.sellerId === actorId) fail("FORBIDDEN", "reinstatement is a platform action", "ফিরিয়ে আনা প্ল্যাটফর্মের কাজ");
  if (listing.status !== "suspended") fail("INVALID_STATE", "only a suspended listing can be reinstated", "শুধু স্থগিত পণ্য ফিরিয়ে আনা যায়");
  listing.status = "published";
  listing.reviewNote = "";
  listing.updatedAt = deps.now();
  return listing;
}

export function archiveListing(deps: Deps, sellerId: string, listingId: string): Listing {
  const listing = getListing(deps, listingId);
  if (listing.sellerId !== sellerId) fail("FORBIDDEN", "only the seller can archive this listing", "শুধু বিক্রেতাই আর্কাইভ করতে পারবেন");
  if (listing.status === "archived") return listing;
  listing.status = "archived";
  listing.updatedAt = deps.now();
  return listing;
}

export interface ListListingsQuery {
  category?: string;
  sellerId?: string;
  currency?: string;
  maxPriceMinor?: number;
  search?: string;
  page?: number;
  pageSize?: number;
}

/** Public catalog: published listings only. */
export function listPublishedListings(deps: Deps, query: ListListingsQuery = {}): Page<Listing> {
  let all = [...deps.store.listings.values()].filter((l) => l.status === "published");
  if (query.category) all = all.filter((l) => l.category === query.category);
  if (query.sellerId) all = all.filter((l) => l.sellerId === query.sellerId);
  if (query.currency) all = all.filter((l) => l.currency === query.currency);
  if (query.maxPriceMinor !== undefined) all = all.filter((l) => l.priceMinor <= (query.maxPriceMinor as number));
  if (query.search) {
    const needle = query.search.toLowerCase();
    all = all.filter((l) => l.title.toLowerCase().includes(needle) || l.description.toLowerCase().includes(needle));
  }
  all.sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0) || b.createdAt - a.createdAt);
  return paginate(all, query.page, query.pageSize);
}

export function listSellerListings(deps: Deps, sellerId: string, page?: number, pageSize?: number): Page<Listing> {
  const all = [...deps.store.listings.values()]
    .filter((l) => l.sellerId === sellerId)
    .sort((a, b) => b.createdAt - a.createdAt);
  return paginate(all, page, pageSize);
}

/** Recompute the visible rating aggregate from visible reviews only. */
export function refreshRating(deps: Deps, listingId: string): void {
  const listing = deps.store.listings.get(listingId);
  if (!listing) return;
  const visible = [...deps.store.reviews.values()].filter((r) => r.listingId === listingId && r.visible);
  listing.ratingCount = visible.length;
  listing.ratingAverage =
    visible.length === 0 ? 0 : Math.round((visible.reduce((s, r) => s + r.rating, 0) / visible.length) * 100) / 100;
}
