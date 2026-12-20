// Bangla + English normalization/tokenization. Dependency-free, deterministic.
// Folding choices (documented, lossy on purpose for search recall):
//  - Unicode NFC after stripping Latin diacritics (café -> cafe)
//  - Bengali digits ০-৯ -> 0-9, zero-width joiner/non-joiner removed
//    (so র‌্য / র্য spellings match), lower-casing
//  - Light stemming: English -ing/-ed/-es/-s; Bangla common suffixes
//    গুলো/গুলি/দেরকে/দের/টিকে/টি/টা when a stem of >=2 code points remains.
//    This is a recall heuristic, not a morphological analyser.

const BN_DIGITS = { "০": "0", "১": "1", "২": "2", "৩": "3", "৪": "4",
  "৫": "5", "৬": "6", "৭": "7", "৮": "8", "৯": "9" };

export const STOPWORDS = new Set([
  // English
  "a", "an", "the", "and", "or", "of", "to", "in", "on", "for", "is", "are",
  "was", "were", "be", "with", "by", "at", "from", "as", "it", "this", "that",
  // Bangla
  "এবং", "ও", "এর", "এ", "এই", "যে", "না", "হয়", "হবে", "করে", "থেকে",
  "জন্য", "সাথে", "আছে", "ছিল", "কি", "কী", "আর", "তো", "ই", "ওই", "সেই",
]);

const BN_SUFFIXES = ["গুলোকে", "গুলো", "গুলি", "দেরকে", "দের", "টিকে", "টি", "টা"];

export function normalizeText(text) {
  if (typeof text !== "string") return "";
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // Latin combining diacritics only; Bangla marks are U+09xx, untouched
    .normalize("NFC")
    .replace(/[০-৯]/g, (d) => BN_DIGITS[d])
    .replace(/[\u200c\u200d\ufeff]/g, "") // ZWNJ, ZWJ, BOM
    .toLowerCase();
}

export function stemToken(token) {
  if (/^[a-z0-9]+$/.test(token)) {
    if (token.length > 5 && token.endsWith("ing")) return token.slice(0, -3);
    if (token.length > 4 && token.endsWith("ed")) return token.slice(0, -2);
    if (token.length > 4 && token.endsWith("es")) return token.slice(0, -2);
    if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss"))
      return token.slice(0, -1);
    return token;
  }
  for (const suf of BN_SUFFIXES) {
    if (token.endsWith(suf) && [...token].length - [...suf].length >= 2)
      return token.slice(0, token.length - suf.length);
  }
  return token;
}

// Tokens are runs of letters/marks/numbers, so Bangla vowel signs and
// virama stay attached to their base letter. Punctuation/emoji separate.
export function tokenize(text, { keepStopwords = false, stem = true } = {}) {
  const raw = normalizeText(text).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const out = [];
  for (const t of raw) {
    if (!keepStopwords && STOPWORDS.has(t)) continue;
    out.push(stem ? stemToken(t) : t);
  }
  return out;
}

export function normalizePhrase(text) {
  return tokenize(text, { keepStopwords: true, stem: false }).join(" ");
}

export function detectLanguage(text) {
  const s = typeof text === "string" ? text : "";
  const bn = (s.match(/[\u0980-\u09ff]/g) ?? []).length;
  const en = (s.match(/[A-Za-z]/g) ?? []).length;
  if (bn && en) return "mixed";
  if (bn) return "bn";
  if (en) return "en";
  return "unknown";
}
