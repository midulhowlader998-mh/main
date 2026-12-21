export type AvatarFormat = "jpeg" | "png" | "webp";
export type ScanStatus = "pending" | "clean" | "infected" | "error";
export type AssetStatus =
  | "published" | "rejected_infected" | "blocked_scan_pending"
  | "blocked_storage_unconfigured" | "blocked_processor_unconfigured"
  | "failed_processing" | "failed_storage" | "superseded" | "deleted";

export interface CropRect { x: number; y: number; width: number; height: number }

export interface ImageInfo {
  format: AvatarFormat;
  width: number;
  height: number;
  /** EXIF orientation 1-8 (jpeg only; 1 = upright). Read before stripping. */
  orientation: number;
  /** True if the inspected bytes still carry metadata (EXIF/XMP/text/...). */
  metadataPresent: boolean;
}

export interface AvatarVariant {
  size: number;
  width: number;
  height: number;
  format: AvatarFormat;
  contentType: string;
  byteLength: number;
  sha256: string;
  /** Host storage key. Internal only — stripped from every public view. */
  storageKey: string;
  url: string | null;
}

export interface AvatarAsset {
  assetId: string;
  accountId: string;
  status: AssetStatus;
  format: AvatarFormat;
  width: number;
  height: number;
  orientation: number;
  /** sha256 of the metadata-stripped source bytes. */
  sourceSha256: string;
  sourceByteLength: number;
  scanStatus: ScanStatus;
  scannerName: string | null;
  scanWaived: boolean;
  variants: AvatarVariant[];
  idempotencyKey: string;
  deletionPendingKeys: string[];
  orphanedKeys: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PublicAvatar {
  accountId: string;
  avatar: {
    assetId: string;
    variants: { size: number; width: number; height: number;
                contentType: string; url: string | null }[];
    updatedAt: string;
  } | null;
  initials: string | null;
}

/** Host port: persistent object storage. Absent = uploads honestly blocked. */
export interface AvatarStorage {
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Host port: real image decode/resize. Must honour orientation + crop and
 *  return exactly the requested square sizes, metadata-free. The service
 *  re-validates every returned variant before publishing. */
export interface AvatarProcessor {
  process(input: {
    bytes: Uint8Array; format: AvatarFormat; width: number; height: number;
    orientation: number; crop: CropRect | null; sizes: number[];
  }): Promise<{ size: number; bytes: Uint8Array }[]>;
}

/** Host port: malware scanner. A verdict counts only when the host verified
 *  the scanner callback (signature/mTLS) and names the scanner. */
export interface AvatarScanner {
  scan(bytes: Uint8Array, format: AvatarFormat): Promise<{
    verdict: "clean" | "infected" | "error";
    scannerName: string;
    signatureVerified: boolean;
  }>;
}

export interface AuditEvent {
  at: string; accountId: string; action: string;
  assetId: string | null; detail: string;
}
