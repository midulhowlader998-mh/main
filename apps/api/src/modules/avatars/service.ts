import { createHash, randomUUID } from "node:crypto";
import { AvatarError, fail } from "./errors.ts";
import {
  ACCEPTED_CONTENT_TYPES, ACCEPT_ATTRIBUTE, MAX_AVATAR_BYTES,
  inspectAndStrip, inspectVariant,
} from "./image.ts";
import { MemoryAvatarStore } from "./store.ts";
import type {
  AssetStatus, AvatarAsset, AvatarProcessor, AvatarScanner, AvatarStorage,
  AvatarVariant, PublicAvatar,
} from "./types.ts";
import {
  assertDeclaredMatches, initialsFor, parseUploadInput, requireAccountId,
} from "./validation.ts";

export const VARIANT_SIZES = Object.freeze([96, 256, 512]);
export const DEFAULT_RATE_LIMIT = Object.freeze(
  { maxUploads: 20, windowMs: 60 * 60 * 1000 });

export interface AvatarServiceOptions {
  store?: MemoryAvatarStore;
  /** Persistent object storage. Absent => uploads blocked (503), honestly. */
  storage?: AvatarStorage | null;
  /** Image decode/resize. Absent => uploads blocked (503), honestly. */
  processor?: AvatarProcessor | null;
  /** Malware scanner. Absent => scanStatus stays "pending". */
  scanner?: AvatarScanner | null;
  /** Default true: pending/errored scans never publish. Setting false is a
   *  host risk decision; the scan state is still reported as pending. */
  requireScanClean?: boolean;
  /** Public base for variant URLs, e.g. https://cdn.example.com/avatars.
   *  Absent => url: null with a stated reason, never a guessed URL. */
  publicBaseUrl?: string | null;
  rateLimit?: { maxUploads: number; windowMs: number };
  now?: () => Date;
  newId?: () => string;
}

export interface UploadResult {
  status: AssetStatus;
  published: boolean;
  replayed: boolean;
  deduped: boolean;
  assetId: string | null;
  scanStatus: AvatarAsset["scanStatus"] | null;
  avatar: PublicAvatar["avatar"];
  blockedReason: string | null;
  messageBn: string;
  messageEn: string;
}

const sha256 = (b: Uint8Array) =>
  createHash("sha256").update(b).digest("hex");
const EXT = { jpeg: "jpg", png: "png", webp: "webp" } as const;

const MESSAGES: Record<string, [string, string]> = {
  published: ["প্রোফাইল ছবি হালনাগাদ হয়েছে।", "Profile photo updated."],
  blocked_storage_unconfigured: [
    "ছবি সংরক্ষণের ব্যবস্থা এখনো চালু হয়নি; পুরোনো ছবিই আছে।",
    "Photo storage is not configured yet; your previous photo is unchanged."],
  blocked_processor_unconfigured: [
    "ছবি প্রক্রিয়াকরণের ব্যবস্থা এখনো চালু হয়নি; পুরোনো ছবিই আছে।",
    "Photo processing is not configured yet; your previous photo is unchanged."],
  blocked_scan_pending: [
    "ছবির নিরাপত্তা যাচাই বাকি; পুরোনো ছবিই আছে।",
    "Photo safety scan is pending; your previous photo is unchanged."],
  rejected_infected: [
    "ছবিটি নিরাপত্তা যাচাইয়ে বাতিল হয়েছে; পুরোনো ছবিই আছে।",
    "The photo failed the safety scan; your previous photo is unchanged."],
  failed_processing: [
    "ছবি প্রক্রিয়া করা যায়নি; পুরোনো ছবিই আছে।",
    "The photo could not be processed; your previous photo is unchanged."],
  failed_storage: [
    "ছবি সংরক্ষণ করা যায়নি; পুরোনো ছবিই আছে।",
    "The photo could not be stored; your previous photo is unchanged."],
};

export class AvatarService {
  #store: MemoryAvatarStore;
  #storage: AvatarStorage | null;
  #processor: AvatarProcessor | null;
  #scanner: AvatarScanner | null;
  #requireScanClean: boolean;
  #publicBaseUrl: string | null;
  #rate: { maxUploads: number; windowMs: number };
  #now: () => Date;
  #newId: () => string;
  #locks = new Map<string, Promise<unknown>>();
  #uploadsEnabled = true;

  constructor(opts: AvatarServiceOptions = {}) {
    this.#store = opts.store ?? new MemoryAvatarStore();
    this.#storage = opts.storage ?? null;
    this.#processor = opts.processor ?? null;
    this.#scanner = opts.scanner ?? null;
    this.#requireScanClean = opts.requireScanClean ?? true;
    this.#publicBaseUrl = opts.publicBaseUrl?.replace(/\/+$/, "") ?? null;
    if (this.#publicBaseUrl && !/^https:\/\//.test(this.#publicBaseUrl))
      fail("CONFIG_INVALID", "publicBaseUrl must be an https URL", 500);
    this.#rate = opts.rateLimit ?? { ...DEFAULT_RATE_LIMIT };
    this.#now = opts.now ?? (() => new Date());
    this.#newId = opts.newId ?? (() => randomUUID());
  }

  /** Limits the UI must mirror so screen and server tell the same truth. */
  uploadPolicy() {
    return {
      accept: ACCEPT_ATTRIBUTE,
      contentTypes: Object.values(ACCEPTED_CONTENT_TYPES),
      maxBytes: MAX_AVATAR_BYTES,
      variantSizes: [...VARIANT_SIZES],
      storageConfigured: this.#storage !== null,
      processorConfigured: this.#processor !== null,
      scannerConfigured: this.#scanner !== null,
      requireScanClean: this.#requireScanClean,
      uploadsEnabled: this.#uploadsEnabled,
    };
  }

  setUploadsEnabled(actor: string, enabled: boolean, reason: string): void {
    requireAccountId(actor);
    if (typeof reason !== "string" || !reason.trim())
      fail("VALIDATION_ERROR", "a reason is required", 422);
    this.#uploadsEnabled = enabled;
    this.#store.audit({ at: this.#now().toISOString(), accountId: actor,
      action: enabled ? "uploads_enabled" : "uploads_disabled",
      assetId: null, detail: reason.trim().slice(0, 200) });
  }

  async #serialize<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.#locks.get(accountId) ?? Promise.resolve();
    const run = prior.then(fn, fn);
    this.#locks.set(accountId, run.catch(() => undefined));
    return run;
  }

  #publicAvatar(asset: AvatarAsset | null): PublicAvatar["avatar"] {
    if (!asset || asset.status !== "published") return null;
    return {
      assetId: asset.assetId,
      variants: asset.variants.map((v) => ({
        size: v.size, width: v.width, height: v.height,
        contentType: v.contentType, url: v.url,
      })),
      updatedAt: asset.updatedAt,
    };
  }

  getAvatar(accountId: string, displayName?: string | null): PublicAvatar {
    requireAccountId(accountId);
    const asset = this.#store.currentAsset(accountId);
    const avatar = this.#publicAvatar(asset);
    return { accountId, avatar,
             initials: avatar ? null : initialsFor(displayName) };
  }

  #result(asset: AvatarAsset, extra: Partial<UploadResult> = {}): UploadResult {
    const [messageBn, messageEn] = MESSAGES[asset.status] ??
      MESSAGES.failed_processing;
    return {
      status: asset.status,
      published: asset.status === "published",
      replayed: false, deduped: false,
      assetId: asset.assetId, scanStatus: asset.scanStatus,
      avatar: this.#publicAvatar(this.#store.currentAsset(asset.accountId)),
      blockedReason: asset.status.startsWith("blocked_")
        ? asset.status : null,
      messageBn, messageEn, ...extra,
    };
  }

  #record(asset: AvatarAsset, action: string, detail = ""): AvatarAsset {
    asset.updatedAt = this.#now().toISOString();
    this.#store.saveAsset(asset);
    this.#store.audit({ at: asset.updatedAt, accountId: asset.accountId,
      action, assetId: asset.assetId, detail });
    return asset;
  }

  async uploadAvatar(actorAccountId: string, rawInput: unknown):
      Promise<UploadResult> {
    const accountId = requireAccountId(actorAccountId);
    const input = parseUploadInput(rawInput);
    if (!this.#uploadsEnabled)
      fail("MODULE_DISABLED", "photo uploads are temporarily disabled", 503);
    // Rate reservation is synchronous and recorded even when refused, so a
    // concurrent burst cannot slip past the budget (QA/Security lesson).
    if (!this.#store.reserveAttempt(accountId, this.#now().getTime(),
                                    this.#rate.windowMs,
                                    this.#rate.maxUploads))
      fail("UPLOAD_RATE_LIMITED", "too many photo uploads; try again later",
           429);
    return this.#serialize(accountId, () => this.#upload(accountId, input));
  }

  async #upload(accountId: string,
                input: ReturnType<typeof parseUploadInput>):
      Promise<UploadResult> {
    const { info, stripped } = inspectAndStrip(input.bytes);
    assertDeclaredMatches(input.declaredContentType ?? null, info.format);
    const sourceSha256 = sha256(stripped);

    const prior = this.#store.findByIdempotency(accountId,
                                                input.idempotencyKey);
    if (prior) {
      if (prior.sourceSha256 !== sourceSha256)
        fail("IDEMPOTENCY_CONFLICT",
             "idempotencyKey was already used for a different photo", 409);
      return this.#result(prior, { replayed: true });
    }
    const current = this.#store.currentAsset(accountId);
    if (current?.status === "published" &&
        current.sourceSha256 === sourceSha256)
      return this.#result(current, { deduped: true });

    const now = this.#now().toISOString();
    const asset: AvatarAsset = {
      assetId: this.#newId(), accountId, status: "blocked_scan_pending",
      format: info.format, width: info.width, height: info.height,
      orientation: info.orientation, sourceSha256,
      sourceByteLength: stripped.length, scanStatus: "pending",
      scannerName: null, scanWaived: !this.#requireScanClean,
      variants: [], idempotencyKey: input.idempotencyKey,
      deletionPendingKeys: [], orphanedKeys: [],
      createdAt: now, updatedAt: now,
    };

    // 1) Malware scan. No scanner / unverified verdict => stays pending.
    if (this.#scanner) {
      try {
        const verdict = await this.#scanner.scan(stripped, info.format);
        if (verdict.signatureVerified && verdict.scannerName?.trim()) {
          asset.scanStatus = verdict.verdict;
          asset.scannerName = verdict.scannerName.trim().slice(0, 100);
        }
      } catch { asset.scanStatus = "error"; }
    }
    if (asset.scanStatus === "infected") {
      asset.status = "rejected_infected";
      return this.#result(this.#record(asset, "upload_rejected_infected"));
    }
    if (this.#requireScanClean && asset.scanStatus !== "clean") {
      asset.status = "blocked_scan_pending";
      return this.#result(this.#record(asset, "upload_blocked_scan"));
    }

    // 2) Processor + storage must really exist; never fake either.
    if (!this.#processor) {
      asset.status = "blocked_processor_unconfigured";
      return this.#result(this.#record(asset, "upload_blocked_processor"));
    }
    if (!this.#storage) {
      asset.status = "blocked_storage_unconfigured";
      return this.#result(this.#record(asset, "upload_blocked_storage"));
    }

    // 3) Process, then re-validate every variant before storing anything.
    let produced: { size: number; bytes: Uint8Array }[];
    try {
      produced = await this.#processor.process({
        bytes: stripped, format: info.format, width: info.width,
        height: info.height, orientation: info.orientation,
        crop: input.crop ?? null, sizes: [...VARIANT_SIZES],
      });
    } catch {
      asset.status = "failed_processing";
      return this.#result(this.#record(asset, "upload_failed_processing"));
    }
    const bySize = new Map<number, Uint8Array>();
    try {
      if (!Array.isArray(produced) || produced.length !== VARIANT_SIZES.length)
        fail("VARIANT_INVALID", "processor must return every variant size");
      for (const v of produced) {
        if (!VARIANT_SIZES.includes(v.size as never) || bySize.has(v.size))
          fail("VARIANT_INVALID", "processor returned an unexpected variant");
        bySize.set(v.size, v.bytes);
      }
      for (const size of VARIANT_SIZES) inspectVariant(bySize.get(size)!, size);
    } catch (e) {
      asset.status = "failed_processing";
      const detail = e instanceof AvatarError ? e.code : "VARIANT_INVALID";
      return this.#result(this.#record(asset, "upload_failed_processing",
                                       detail));
    }

    // 4) Store all variants; on any failure remove what landed (or record
    //    orphans honestly) and keep the previous photo current.
    const variants: AvatarVariant[] = [];
    try {
      for (const size of VARIANT_SIZES) {
        const bytes = bySize.get(size)!;
        const vInfo = inspectVariant(bytes, size);
        const key = `avatars/${asset.assetId}/${size}.${EXT[vInfo.format]}`;
        await this.#storage.put(key, bytes,
                                ACCEPTED_CONTENT_TYPES[vInfo.format]);
        variants.push({
          size, width: vInfo.width, height: vInfo.height,
          format: vInfo.format,
          contentType: ACCEPTED_CONTENT_TYPES[vInfo.format],
          byteLength: bytes.length, sha256: sha256(bytes), storageKey: key,
          url: this.#publicBaseUrl
            ? `${this.#publicBaseUrl}/${asset.assetId}/${size}` : null,
        });
      }
    } catch {
      for (const v of variants) {
        try { await this.#storage.delete(v.storageKey); }
        catch { asset.orphanedKeys.push(v.storageKey); }
      }
      asset.status = "failed_storage";
      return this.#result(this.#record(asset, "upload_failed_storage"));
    }

    // 5) Publish: one pointer swap. Previous variants are then deleted;
    //    failures stay visible as deletionPending, never silently dropped.
    asset.variants = variants;
    asset.status = "published";
    this.#record(asset, "upload_published");
    const previous = this.#store.publishCurrent(accountId, asset.assetId);
    if (previous && previous.assetId !== asset.assetId) {
      previous.status = "superseded";
      for (const v of previous.variants) {
        try { await this.#storage.delete(v.storageKey); }
        catch { previous.deletionPendingKeys.push(v.storageKey); }
      }
      this.#record(previous, "avatar_superseded",
                   previous.deletionPendingKeys.length
                     ? "deletion_pending" : "");
    }
    return this.#result(asset);
  }

  async deleteAvatar(actorAccountId: string): Promise<{
    deleted: boolean; deletionPending: boolean;
    avatar: null; messageBn: string; messageEn: string;
  }> {
    const accountId = requireAccountId(actorAccountId);
    return this.#serialize(accountId, async () => {
      const current = this.#store.clearCurrent(accountId);
      if (!current)
        return { deleted: false, deletionPending: false, avatar: null,
                 messageBn: "কোনো প্রোফাইল ছবি নেই।",
                 messageEn: "There is no profile photo to delete." };
      current.status = "deleted";
      if (this.#storage) {
        for (const v of current.variants) {
          try { await this.#storage.delete(v.storageKey); }
          catch { current.deletionPendingKeys.push(v.storageKey); }
        }
      } else {
        // Bytes may exist in a provider we cannot reach: say so.
        current.deletionPendingKeys.push(
          ...current.variants.map((v) => v.storageKey));
      }
      this.#record(current, "avatar_deleted",
                   current.deletionPendingKeys.length
                     ? "deletion_pending" : "");
      return { deleted: true,
               deletionPending: current.deletionPendingKeys.length > 0,
               avatar: null,
               messageBn: "প্রোফাইল ছবি মুছে ফেলা হয়েছে।",
               messageEn: "Profile photo deleted." };
    });
  }

  auditLog() { return this.#store.auditLog(); }
  store(): MemoryAvatarStore { return this.#store; }
}
