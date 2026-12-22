// ধাপ ৭৯৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। খণ্ডের API (POST /api/qa/gates/:id/check,
// GET /api/qa/gates/:id, POST /api/qa/evidence) এই নাম-স্থানের
// নিচে বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { proofGateScreen, proofGateErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const PROOF_GATE_ROUTES = Object.freeze([
  "POST /api/platform/proof-gate/gates",
  "GET /api/platform/proof-gate/gates",
  "GET /api/platform/proof-gate/gates/:gateKey",
  "POST /api/platform/proof-gate/gates/:gateKey/evidence",
  "GET /api/platform/proof-gate/gates/:gateKey/evidence",
  "POST /api/platform/proof-gate/gates/:gateKey/evidence/:evidenceId/lost",
  "POST /api/platform/proof-gate/gates/:gateKey/check",
  "POST /api/platform/proof-gate/gates/:gateKey/pass",
  "POST /api/platform/proof-gate/gates/:gateKey/conditional-pass",
  "POST /api/platform/proof-gate/gates/:gateKey/block",
  "POST /api/platform/proof-gate/gates/:gateKey/revoke",
  "POST /api/platform/proof-gate/gates/:gateKey/withdraw",
  "POST /api/platform/proof-gate/gates/:gateKey/tighten",
  "GET /api/platform/proof-gate/gates/:gateKey/unproven",
  "GET /api/platform/proof-gate/gates/:gateKey/release-check",
  "GET /api/platform/proof-gate/screen",
  "GET /api/admin/platform/proof-gate/audit",
  "GET /api/admin/platform/proof-gate/stats",
]);
export function createProofGateRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/proof-gate";
      if (method === "POST" && clean === `${base}/gates`)
        return { status: 201, body: service.createGate(a, body) };
      if (method === "GET" && clean === `${base}/gates`)
        return { status: 200, body: service.listGates(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: proofGateScreen(
          service.screenData(a, query.gateKey ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/proof-gate/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/proof-gate/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/gates/([^/]+)/evidence/([^/]+)/lost$`));
      if (method === "POST" && m)
        return { status: 200, body: service.markEvidenceLost(
          a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/gates/([^/]+)/(evidence|check|pass|`
        + "conditional-pass|block|revoke|withdraw|tighten)$"));
      if (method === "POST" && m) {
        const fn = { evidence: "submitEvidence", check: "checkGate",
          pass: "passGate", "conditional-pass": "conditionalPass",
          block: "blockGate", revoke: "revokePass",
          withdraw: "withdrawGate", tighten: "tightenGate" }[m[2]];
        const result = await service[fn](a, dec(m[1]), body);
        return { status: m[2] === "evidence" ? 201 : 200,
          body: result };
      }
      m = clean.match(new RegExp(
        `^${base}/gates/([^/]+)/(evidence|unproven|release-check)$`));
      if (method === "GET" && m) {
        const fn = { evidence: "listEvidence",
          unproven: "unprovenReport",
          "release-check": "releaseCheck" }[m[2]];
        return { status: 200, body: service[fn](a, dec(m[1])) };
      }
      m = clean.match(new RegExp(`^${base}/gates/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getGate(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/proof-gate");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: proofGateErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: proofGateErrorScreen(code, locale) } };
    }
  };
}
