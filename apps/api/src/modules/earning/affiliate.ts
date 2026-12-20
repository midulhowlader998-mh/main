// Affiliate / referral accounts. Commission is earned only on a real paid
// order, at the rate the seller set on the listing, after the same hold
// window as seller earnings. Self-referral and seller-referral never pay.

import { fail, requireNonEmpty } from "./errors.ts";
import type { Deps } from "./store.ts";
import type { AffiliateAccount } from "./types.ts";

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L lookalikes

function generateCode(deps: Deps): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = "";
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
    if (!deps.store.affiliatesByCode.has(code)) return code;
  }
  fail("CONFLICT", "could not allocate a referral code, try again", "রেফারেল কোড তৈরি করা যায়নি, আবার চেষ্টা করুন");
}

export function registerAffiliate(deps: Deps, userId: string, requestedCode?: string): AffiliateAccount {
  requireNonEmpty(userId, "userId", 128);
  const existing = deps.store.affiliatesByUser.get(userId);
  if (existing) return existing;
  let code: string;
  if (requestedCode !== undefined) {
    code = requireNonEmpty(requestedCode, "code", 24).toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{2,23}$/.test(code)) {
      fail("VALIDATION", "referral code must be 3-24 letters/digits/-/_", "রেফারেল কোড ৩-২৪ অক্ষর/সংখ্যা/-/_ হতে হবে");
    }
    if (deps.store.affiliatesByCode.has(code)) fail("CONFLICT", "this referral code is taken", "এই রেফারেল কোড অন্য কেউ নিয়েছেন");
  } else {
    code = generateCode(deps);
  }
  const account: AffiliateAccount = { userId, code, createdAt: deps.now() };
  deps.store.affiliatesByCode.set(code, account);
  deps.store.affiliatesByUser.set(userId, account);
  return account;
}

export function getAffiliateByCode(deps: Deps, code: string): AffiliateAccount {
  const account = deps.store.affiliatesByCode.get(requireNonEmpty(code, "affiliateCode", 24).toUpperCase());
  if (!account) fail("NOT_FOUND", "referral code not found", "রেফারেল কোড পাওয়া যায়নি");
  return account as AffiliateAccount;
}

export interface AffiliateStats {
  code: string;
  attributedOrders: number;
  paidOrders: number;
  /** Net commission credited (after refund debits), per currency. */
  commissionByCurrency: Record<string, number>;
}

export function affiliateStats(deps: Deps, userId: string): AffiliateStats {
  const account = deps.store.affiliatesByUser.get(userId);
  if (!account) fail("NOT_FOUND", "no affiliate account for this user", "এই ব্যবহারকারীর অ্যাফিলিয়েট অ্যাকাউন্ট নেই");
  const orders = [...deps.store.orders.values()].filter((o) => o.affiliateId === userId);
  const commissionByCurrency: Record<string, number> = {};
  for (const entry of deps.store.ledger) {
    if (entry.accountId !== userId) continue;
    if (entry.type !== "affiliate_commission" && entry.type !== "refund_debit") continue;
    // refund_debit rows for this account are the affiliate share reversal.
    commissionByCurrency[entry.currency] = (commissionByCurrency[entry.currency] ?? 0) + entry.amountMinor;
  }
  return {
    code: (account as AffiliateAccount).code,
    attributedOrders: orders.length,
    paidOrders: orders.filter((o) => o.paidAt !== null).length,
    commissionByCurrency,
  };
}
