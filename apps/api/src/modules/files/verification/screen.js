// Verification badge model (step 88): screen says exactly what the API
// says. Three spec states (চলছে / ছাড়া পেয়েছে / আটকানো) plus honest
// unknown; unavailable renders as blocked, never as cleared.
import { statusMessage } from "./service.js";

const BADGE = {
  queued:      { state: "in_progress", tone: "warning" },
  running:     { state: "in_progress", tone: "warning" },
  cleared:     { state: "cleared", tone: "success" },
  blocked:     { state: "blocked", tone: "danger" },
  unavailable: { state: "blocked", tone: "danger" },
  unknown:     { state: "unknown", tone: "danger" },
};
export function verificationBadge(verification, locale = "bn") {
  const status = verification?.status ?? "unknown";
  const badge = BADGE[status] ?? BADGE.unknown;
  return { ...badge, status,
    label: statusMessage(status, locale),
    labels: { bn: statusMessage(status, "bn"), en: statusMessage(status, "en") },
    canDownload: status === "cleared",
    canRevalidate: status === "unavailable",
    // Mobile: badge is text, not colour-only; min touch target when tappable.
    minTouchTargetPx: status === "unavailable" ? 44 : null };
}
