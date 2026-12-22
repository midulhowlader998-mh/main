// ধাপ ৬৩১ ধরন সংজ্ঞা: প্রকাশ্য চুক্তির আকার। বেঞ্চমার্ক ক্ষেত্র নেই;
// অজানা মান null, বানানো মান নয়।
export type RoutingRole = "super_admin" | "tenant_admin" | "developer" | "member";
export type AgeClass = "child" | "teen" | "adult" | "unknown";
export type CostTier = "economy" | "standard" | "premium";
export type HealthState = "healthy" | "degraded" | "down" | "unknown";
export interface RoutingActor {
  tenantId: string; actorId: string; role: RoutingRole; ageClass?: AgeClass;
}
export interface RegisteredModel {
  id: string; providerId: string; nameBn: string; nameEn: string;
  capabilities: string[]; inputModalities: string[]; outputModalities: string[];
  languages: string[]; contextTokens: number | null; costTier: CostTier | null;
  pricePerMillionTokensMinor: number | null; currency: string | null;
  childSafe: boolean; enabled: boolean; health: "unknown";
}
export interface RoutingRule {
  id: string; taskType: string | null; language: string | null;
  priority: number; maxCostTier: CostTier | null;
  minContextTokens: number | null; requiredCapabilities: string[];
  modelChain: string[]; enabled: boolean;
}
export interface TenantOverride {
  id: string; taskType: string | null; language: string | null;
  maxCostTier: CostTier | null; allowedModelIds: string[] | null;
  deniedModelIds: string[]; enabled: boolean;
}
export interface RouteDecision {
  decisionId: string | null; modelId: string; providerId: string;
  ruleId: string; fallbackChain: string[];
  health: Record<string, HealthState>; healthUnknown: boolean;
  childSafeRequired: boolean; costTier: CostTier | null;
  pricePerMillionTokensMinor: number | null; currency: string | null;
  skipped: { modelId: string; reason: string;
    messages: { bn: string; en: string } }[];
  simulated: boolean; duplicate: boolean;
}
