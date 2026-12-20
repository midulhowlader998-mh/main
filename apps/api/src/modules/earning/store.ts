// Storage port for the earning module. The in-memory implementation is the
// reference behaviour; a SQL adapter must preserve the same semantics
// (append-only ledger, unique slug/code/idempotency constraints).

import type {
  AffiliateAccount,
  Coupon,
  Entitlement,
  LedgerEntry,
  Listing,
  Order,
  Payout,
  Refund,
  Review,
} from "./types.ts";

export interface EarningStore {
  listings: Map<string, Listing>;
  coupons: Map<string, Coupon>;
  orders: Map<string, Order>;
  entitlements: Map<string, Entitlement>;
  ledger: LedgerEntry[]; // append-only
  payouts: Map<string, Payout>;
  affiliatesByCode: Map<string, AffiliateAccount>;
  affiliatesByUser: Map<string, AffiliateAccount>;
  reviews: Map<string, Review>;
  refunds: Map<string, Refund>;
  /** `${buyerId}:${idempotencyKey}` -> orderId */
  orderIdempotency: Map<string, string>;
  /** `${orderId}:${idempotencyKey}` -> refundId */
  refundIdempotency: Map<string, string>;
}

export function createMemoryStore(): EarningStore {
  return {
    listings: new Map(),
    coupons: new Map(),
    orders: new Map(),
    entitlements: new Map(),
    ledger: [],
    payouts: new Map(),
    affiliatesByCode: new Map(),
    affiliatesByUser: new Map(),
    reviews: new Map(),
    refunds: new Map(),
    orderIdempotency: new Map(),
    refundIdempotency: new Map(),
  };
}

export interface EarningConfig {
  /** Platform fee in basis points of the paid amount. Default 1000 = 10%. */
  platformFeeBps: number;
  /** Escrow-style hold before earnings become withdrawable. Default 7 days. */
  holdMs: number;
  /** Minimum payout, minor units. Default 1000 (e.g. 10.00 BDT/USD). */
  minPayoutMinor: number;
  /** How long an unpaid order holds its coupon slot. Default 30 minutes. */
  orderTtlMs: number;
}

export const DEFAULT_CONFIG: EarningConfig = {
  platformFeeBps: 1000,
  holdMs: 7 * 24 * 60 * 60 * 1000,
  minPayoutMinor: 1000,
  orderTtlMs: 30 * 60 * 1000,
};

export interface Deps {
  store: EarningStore;
  config: EarningConfig;
  now: () => number;
  newId: () => string;
}

export function defaultDeps(overrides: Partial<Deps> = {}): Deps {
  return {
    store: overrides.store ?? createMemoryStore(),
    config: { ...DEFAULT_CONFIG, ...(overrides.config ?? {}) },
    now: overrides.now ?? (() => Date.now()),
    newId: overrides.newId ?? (() => globalThis.crypto.randomUUID()),
  };
}
