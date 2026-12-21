// Card/secret field detection for payment requests (steps 111-115,
// hardened after the steps 66-115 wiring security recheck).
//
// Matching is by field-name token boundary, never substring: a key
// is split on separators, camelCase and letter/digit transitions,
// so cardNumber / card_number / PAN / userPan / cvvCode match,
// while companyName ("com-pan-y"), companion, panel, japan,
// secretary and wildcard do not. A short list of concatenated
// compounds (cardnumber, creditcard, apikey, ...) covers the
// separator-free spellings tokenisation cannot split.
//
// The scan recurses through nested objects AND arrays
// (items: [{ cardNumber }]) iteratively, so deeply nested bodies
// cannot overflow the stack and cyclic host objects cannot loop.

const CARD_TOKENS = new Set(["card", "cards", "cvv", "cvc", "pan", "expiry"]);
const CARD_COMPOUNDS = new Set([
  "cardnumber", "cardno", "cardnum", "cardholder", "cardholdername",
  "cardtype", "cardbrand", "cardlast4", "cardpan",
  "creditcard", "creditcardnumber", "debitcard", "debitcardnumber",
  "paymentcard", "bankcard", "cvvcode", "cvccode", "pannumber",
  "primaryaccountnumber", "expirydate", "expirymonth", "expiryyear",
  "expmonth", "expyear",
]);
const SECRET_TOKENS = new Set([
  "secret", "secrets", "password", "passwords", "passwd",
  "credential", "credentials", "token", "tokens",
]);
const SECRET_COMPOUNDS = new Set([
  "apikey", "privatekey", "accesskey", "authkey", "signingkey",
  "secretkey", "accesstoken", "refreshtoken", "clientsecret",
  "webhooksecret",
]);
// Adjacent-token pairs that are only forbidden together:
// expMonth / exp_year (but not a bare "exp"), apiKey / private_key.
const CARD_PAIRS = new Set(["exp month", "exp year"]);
const SECRET_PAIRS = new Set([
  "api key", "private key", "access key", "auth key", "signing key",
]);

/** Split a field name into lowercase word tokens at its boundaries. */
export function fieldTokens(key) {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([A-Za-z])([0-9])/g, "$1 $2")
    .replace(/([0-9])([A-Za-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((token) => token.toLowerCase());
}

function matches(key, tokens, compounds, pairs) {
  const parts = fieldTokens(key);
  if (parts.some((part) => tokens.has(part))) return true;
  if (compounds.has(parts.join(""))) return true;
  for (let i = 0; i + 1 < parts.length; i++)
    if (pairs.has(`${parts[i]} ${parts[i + 1]}`)) return true;
  return false;
}

export function isCardField(key) {
  return matches(key, CARD_TOKENS, CARD_COMPOUNDS, CARD_PAIRS);
}

export function isSecretField(key) {
  return matches(key, SECRET_TOKENS, SECRET_COMPOUNDS, SECRET_PAIRS);
}

/**
 * First card/secret field anywhere inside `value` (nested objects
 * and arrays included), as { kind: "card" | "secret", field }, or
 * null. Only field names are inspected, never values, so the
 * result is safe to put in an error response.
 */
export function findForbiddenField(value) {
  const seen = new WeakSet();
  const stack = [{ node: value, entries: null, index: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (!frame.node || typeof frame.node !== "object") {
      stack.pop();
      continue;
    }
    if (frame.entries === null) {
      if (seen.has(frame.node)) { stack.pop(); continue; }
      seen.add(frame.node);
      frame.entries = Array.isArray(frame.node)
        ? frame.node.map((item) => [null, item])
        : Object.entries(frame.node);
    }
    if (frame.index >= frame.entries.length) { stack.pop(); continue; }
    const [key, child] = frame.entries[frame.index++];
    if (key !== null) {
      if (isCardField(key)) return { kind: "card", field: key };
      if (isSecretField(key)) return { kind: "secret", field: key };
    }
    if (child && typeof child === "object")
      stack.push({ node: child, entries: null, index: 0 });
  }
  return null;
}
