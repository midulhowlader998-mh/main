// ধাপ ৫৬১ ধরন সংজ্ঞা: প্রকাশ্য চুক্তির আকার। ভিতরের ক্ষেত্র এখানে নেই।
export type SdkScope =
  | "identity.read" | "site.read" | "content.read"
  | "capability.invoke" | "webhook.verify";
export type SdkRole = "developer" | "docs_maintainer" | "reviewer" | "super_admin";
export interface SdkActor { tenantId: string; actorId: string; role: SdkRole }
export interface CreatedKey {
  keyId: string; prefix: string; rawKey: string | null;
  rawShownOnce: true; duplicate: boolean; scopes: SdkScope[];
}
export interface PublicKey {
  keyId: string; name: string; prefix: string; scopes: SdkScope[];
  rateLimit: { limit: number; windowSec: number };
  expiresAt: string | null; revoked: boolean;
}
export interface SdkRelease {
  version: string; state: "draft" | "approved" | "published" | "yanked";
  breaking: boolean; changelogBn: string; changelogEn: string;
}
export interface SdkClient {
  version: string;
  whoami(): Promise<unknown>;
  siteInfo(): Promise<unknown>;
  readContent(contentId: string): Promise<unknown>;
  invokeCapability(name: string, payload?: object): Promise<unknown>;
}
