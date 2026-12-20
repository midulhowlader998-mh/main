import { fail } from "./errors.js";

// Allowlist only. Extension AND declared MIME must agree; executables, scripts
// and active-content types (html/svg/js/…) are absent on purpose — they are
// rejected, never "served safely" by wishful thinking. Per-type caps sit under
// a global cap; the host may lower (never silently raise past a type cap via
// config — raising requires editing this catalogue, a reviewed change).
const MB = 1024 * 1024;
export const ALLOWED_TYPES = Object.freeze({
  png:  { mimes: ["image/png"], category: "image", maxBytes: 10 * MB },
  jpg:  { mimes: ["image/jpeg"], category: "image", maxBytes: 10 * MB },
  jpeg: { mimes: ["image/jpeg"], category: "image", maxBytes: 10 * MB },
  gif:  { mimes: ["image/gif"], category: "image", maxBytes: 10 * MB },
  webp: { mimes: ["image/webp"], category: "image", maxBytes: 10 * MB },
  pdf:  { mimes: ["application/pdf"], category: "document", maxBytes: 25 * MB },
  txt:  { mimes: ["text/plain"], category: "document", maxBytes: 5 * MB },
  md:   { mimes: ["text/markdown", "text/plain"], category: "document", maxBytes: 5 * MB },
  csv:  { mimes: ["text/csv", "text/plain"], category: "document", maxBytes: 10 * MB },
  json: { mimes: ["application/json", "text/plain"], category: "document", maxBytes: 10 * MB },
  docx: { mimes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"], category: "document", maxBytes: 25 * MB },
  xlsx: { mimes: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"], category: "document", maxBytes: 25 * MB },
  pptx: { mimes: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"], category: "document", maxBytes: 50 * MB },
  zip:  { mimes: ["application/zip", "application/x-zip-compressed"], category: "archive", maxBytes: 100 * MB },
  mp3:  { mimes: ["audio/mpeg"], category: "audio", maxBytes: 50 * MB },
  mp4:  { mimes: ["video/mp4"], category: "video", maxBytes: 100 * MB },
});
export const BLOCKED_EXTENSIONS = Object.freeze(new Set([
  "exe","dll","so","dylib","sh","bash","bat","cmd","com","msi","dmg","pkg","deb","rpm",
  "js","mjs","cjs","ts","php","py","rb","pl","jsp","asp","aspx","html","htm","xhtml",
  "svg","xml","jar","class","apk","ipa","scr","ps1","vbs","wsf","hta","lnk","url",
]));
export const GLOBAL_MAX_BYTES = 100 * MB;
export const VISIBILITIES = Object.freeze(["private", "tenant"]);

const bad = (code, msg, extra) => fail(code, msg, { statusCode: 422, ...extra });

export function parseFilename(filename) {
  if (typeof filename !== "string") bad("FILENAME_INVALID", "filename must be a string");
  const name = filename.normalize("NFC");
  if (name.length < 1 || name.length > 255) bad("FILENAME_INVALID", "filename must be 1-255 characters");
  if (/[/\\\0-\x1f\x7f]/.test(name)) bad("FILENAME_INVALID", "filename must not contain path separators or control characters");
  if (name !== name.trim() || name.endsWith(".") || name.endsWith(" "))
    bad("FILENAME_INVALID", "filename must not have leading/trailing space or a trailing dot");
  if (name.startsWith(".")) bad("FILENAME_INVALID", "hidden/dot files are not accepted");
  const parts = name.split(".");
  if (parts.length < 2 || !parts.at(-1)) bad("EXTENSION_MISSING", "filename must have an extension");
  const extension = parts.at(-1).toLowerCase();
  // Double-extension smuggling: report.exe.pdf / photo.pdf.exe both rejected.
  for (const inner of parts.slice(1, -1))
    if (BLOCKED_EXTENSIONS.has(inner.toLowerCase()))
      bad("EXTENSION_BLOCKED", `blocked inner extension in filename: .${inner.toLowerCase()}`);
  if (BLOCKED_EXTENSIONS.has(extension)) bad("EXTENSION_BLOCKED", `file type .${extension} is not accepted`);
  if (!ALLOWED_TYPES[extension]) bad("EXTENSION_NOT_ALLOWED", `file type .${extension} is not in the allowlist`);
  if (!parts[0]) bad("FILENAME_INVALID", "filename must have a name before the extension");
  return { filename: name, extension };
}

export function validateUploadDeclaration({ filename, contentType, sizeBytes, sha256 = null } = {},
                                          { maxFileBytes = GLOBAL_MAX_BYTES } = {}) {
  const { filename: name, extension } = parseFilename(filename);
  const spec = ALLOWED_TYPES[extension];
  if (typeof contentType !== "string" || !contentType.trim())
    bad("CONTENT_TYPE_REQUIRED", "contentType is required");
  const mime = contentType.split(";")[0].trim().toLowerCase();
  if (!spec.mimes.includes(mime))
    bad("CONTENT_TYPE_MISMATCH", `contentType ${mime} does not match .${extension} (expected ${spec.mimes.join(" or ")})`);
  if (!Number.isInteger(sizeBytes) || sizeBytes < 1)
    bad("SIZE_INVALID", "sizeBytes must be a positive integer (empty files are rejected)");
  const cap = Math.min(spec.maxBytes, maxFileBytes);
  if (sizeBytes > cap)
    bad("SIZE_EXCEEDED", `file is ${sizeBytes} bytes; limit for .${extension} is ${cap} bytes`,
        { statusCode: 413, details: { sizeBytes, limitBytes: cap } });
  let checksum = null;
  if (sha256 != null) {
    if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(sha256))
      bad("CHECKSUM_INVALID", "sha256 must be 64 hex characters");
    checksum = sha256.toLowerCase();
  }
  return { filename: name, extension, contentType: mime, category: spec.category,
           sizeBytes, sha256: checksum, limitBytes: cap };
}

// Magic-byte sniffing of the first bytes the host actually received. Declared
// type alone is never trusted for binary formats. Text formats must not carry
// NUL bytes in the header. Unknown/absent header = caller decides (service
// requires it for binary categories).
const startsWith = (b, sig) => sig.every((v, i) => b[i] === v);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const MAGIC = {
  png: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpg: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  jpeg: (b) => startsWith(b, [0xff, 0xd8, 0xff]),
  gif: (b) => startsWith(b, ascii("GIF8")),
  webp: (b) => startsWith(b, ascii("RIFF")) && startsWith(b.subarray(8), ascii("WEBP")),
  pdf: (b) => startsWith(b, ascii("%PDF-")),
  zip: (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
  docx: (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
  xlsx: (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
  pptx: (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]),
  mp3: (b) => startsWith(b, ascii("ID3")) || startsWith(b, [0xff, 0xfb]) || startsWith(b, [0xff, 0xf3]),
  mp4: (b) => startsWith(b.subarray(4), ascii("ftyp")),
};
export const TEXT_EXTENSIONS = Object.freeze(new Set(["txt", "md", "csv", "json"]));

export function sniffHeader(extension, headerBytes) {
  if (headerBytes == null) return { checked: false, ok: null };
  const b = headerBytes instanceof Uint8Array ? headerBytes : Uint8Array.from(headerBytes);
  if (b.length === 0) return { checked: true, ok: false };
  if (TEXT_EXTENSIONS.has(extension)) return { checked: true, ok: !b.includes(0) };
  const fn = MAGIC[extension];
  if (!fn) return { checked: false, ok: null };
  return { checked: true, ok: fn(b) };
}

/** Safe Content-Disposition filename: never echoes raw user input into a header. */
export function safeDownloadName(filename) {
  const cleaned = String(filename).normalize("NFC").replace(/["\r\n\\]/g, "_");
  const asciiFallback = cleaned.replace(/[^\x20-\x7e]/g, "_") || "file";
  return { ascii: asciiFallback, utf8: cleaned };
}
