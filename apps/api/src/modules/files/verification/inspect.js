// Built-in content inspection (steps 86-90). This layer can only BLOCK or
// pass a file on to the external scanner — it can never declare a file
// clean. "Cleared" requires a hash-bound verdict from a real scanner port
// (see service.js). No scanner configured => file stays blocked, honestly.
import { createHash } from "node:crypto";

export const sha256Hex = (bytes) => createHash("sha256").update(bytes).digest("hex");

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const startsWith = (b, sig, off = 0) => sig.every((v, i) => b[off + i] === v);
// Buffer.indexOf (native search) — a naive scan over a 100 MiB file would
// be a CPU DoS in the verification worker itself.
const contains = (b, sig) =>
  Buffer.from(b.buffer, b.byteOffset, b.byteLength).indexOf(Buffer.from(sig));
// EICAR anti-malware test string: detecting it proves the inspection path
// runs; it is NOT an antivirus and is never reported as one.
const EICAR = ascii("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*");

export function detectType(b) {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(b, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(b, ascii("GIF8"))) return "gif";
  if (startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WEBP"), 8)) return "webp";
  if (startsWith(b, ascii("%PDF-"))) return "pdf";
  if (startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06])) return "zip";
  if (startsWith(b, ascii("ID3")) || startsWith(b, [0xff, 0xfb]) || startsWith(b, [0xff, 0xf3])) return "mp3";
  if (b.length >= 8 && startsWith(b, ascii("ftyp"), 4)) return "mp4";
  if (startsWith(b, ascii("MZ"))) return "executable";
  if (startsWith(b, [0x7f, 0x45, 0x4c, 0x46])) return "executable";
  if (startsWith(b, ascii("#!"))) return "script";
  const head = new TextDecoder("utf-8", { fatal: false })
    .decode(b.subarray(0, Math.min(b.length, 512))).trimStart().toLowerCase();
  if (head.startsWith("<!doctype html") || head.startsWith("<html")) return "html";
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return "svg";
  if (head.startsWith("<?php")) return "script";
  return "unknown";
}

const FAMILY = { jpg: "jpeg", jpeg: "jpeg", docx: "zip", xlsx: "zip", pptx: "zip" };
const TEXT_EXT = new Set(["txt", "md", "csv", "json"]);
const ACTIVE_MARKERS = ["<script", "<?php", "<html", "<iframe", "javascript:"].map(ascii);

const block = (reason) => ({ ok: false, reason });
const pass = (detected) => ({ ok: true, detected });

function trailingAfter(b, endExclusive) {
  for (let i = endExclusive; i < b.length; i++)
    if (![0x09, 0x0a, 0x0d, 0x20].includes(b[i])) return true;
  return false;
}

// Minimal ZIP central-directory reader: names, sizes, flags only. Entry
// bytes are never extracted or executed. Encrypted or nested archives
// cannot be inspected, so they fail closed.
export function inspectZip(b, declaredExt) {
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65536); i--)
    if (startsWith(b, [0x50, 0x4b, 0x05, 0x06], i)) { eocd = i; break; }
  if (eocd < 0) return block("corrupt_archive");
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOff = dv.getUint32(eocd + 16, true);
  if (count > 1000) return block("archive_too_many_entries");
  if (cdOff + cdSize > eocd) return block("corrupt_archive");
  const DANGEROUS = new Set(["exe","dll","so","dylib","sh","bash","bat","cmd","com","msi","scr","ps1","vbs","js","mjs","html","htm","svg","php","jar","apk","lnk","hta"]);
  const names = [];
  let p = cdOff, totalUncompressed = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > b.length || !startsWith(b, [0x50, 0x4b, 0x01, 0x02], p)) return block("corrupt_archive");
    const flags = dv.getUint16(p + 8, true);
    const comp = dv.getUint32(p + 20, true);
    const uncomp = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen));
    if (flags & 0x1) return block("encrypted_archive");
    if (name.startsWith("/") || name.split("/").includes("..") || name.includes("\\"))
      return block("unsafe_archive_path");
    totalUncompressed += uncomp;
    if (uncomp > 500 * 1024 * 1024 || (comp > 0 && uncomp / comp > 100 && uncomp > 10 * 1024 * 1024))
      return block("archive_bomb_suspect");
    const ext = name.includes(".") ? name.split(".").at(-1).toLowerCase() : "";
    if (name.toLowerCase().endsWith("vbaproject.bin")) return block("macro_content");
    if (DANGEROUS.has(ext)) return block("dangerous_archive_entry");
    if (["zip","rar","7z","tar","gz"].includes(ext)) return block("nested_archive");
    names.push(name);
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (totalUncompressed > 1024 * 1024 * 1024) return block("archive_bomb_suspect");
  const required = {
    docx: ["[Content_Types].xml", "word/document.xml"],
    xlsx: ["[Content_Types].xml", "xl/workbook.xml"],
    pptx: ["[Content_Types].xml", "ppt/presentation.xml"],
  }[declaredExt];
  if (required && !required.every((r) => names.includes(r))) return block("type_mismatch");
  return { ok: true, entries: names };
}

function inspectText(b, ext) {
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(b); }
  catch { return block("corrupt_file"); }
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c === 0 || (c < 0x20 && ![0x09, 0x0a, 0x0d].includes(c))) return block("corrupt_file");
  }
  const lower = text.toLowerCase();
  if (lower.includes("<script") || lower.includes("<iframe") || lower.trimStart().startsWith("<!doctype html")
      || lower.trimStart().startsWith("<html") || lower.trimStart().startsWith("<?php"))
    return block("active_content");
  if (ext === "json") { try { JSON.parse(text); } catch { return block("corrupt_file"); } }
  return pass("text");
}

/**
 * Inspect actual bytes against the declared extension. Declared type is
 * never trusted: the real signature decides. Returns {ok, detected} or
 * {ok:false, reason} with a stable reason category (no internal detail).
 */
export function inspectBytes(bytes, declaredExt) {
  const b = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? []);
  const ext = String(declaredExt ?? "").toLowerCase();
  if (b.length === 0) return block("empty_file");
  if (contains(b, EICAR) >= 0) return block("test_signature_detected");
  if (TEXT_EXT.has(ext)) {
    const d = detectType(b);
    if (["executable", "script", "html", "svg"].includes(d)) return block("active_content");
    if (d !== "unknown") return block("type_mismatch"); // binary renamed .txt
    return inspectText(b, ext);
  }
  const detected = detectType(b);
  if (["executable", "script", "html", "svg"].includes(detected)) return block("active_content");
  if (detected === "unknown") return block("unrecognized_type");
  if (detected !== (FAMILY[ext] ?? ext)) return block("type_mismatch");
  // Polyglot guard: active markup buried inside a binary container.
  for (const m of ACTIVE_MARKERS) if (contains(b, m) >= 0) return block("active_content");
  switch (detected) {
    case "png": {
      const iend = contains(b, ascii("IEND"));
      if (iend < 0) return block("corrupt_file");
      if (trailingAfter(b, iend + 8)) return block("trailing_data"); // IEND + CRC
      return pass(detected);
    }
    case "jpeg":
      if (!(b.at(-2) === 0xff && b.at(-1) === 0xd9)) return block("corrupt_file");
      return pass(detected);
    case "gif":
      if (b.at(-1) !== 0x3b) return block("corrupt_file");
      return pass(detected);
    case "webp": {
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      if (b.length < 12 || dv.getUint32(4, true) !== b.length - 8) return block("corrupt_file");
      return pass(detected);
    }
    case "pdf": {
      const tail = new TextDecoder("latin1").decode(b.subarray(Math.max(0, b.length - 1024)));
      const eof = tail.lastIndexOf("%%EOF");
      if (eof < 0) return block("corrupt_file");
      if (tail.slice(eof + 5).trim() !== "") return block("trailing_data");
      const all = new TextDecoder("latin1").decode(b);
      if (/\/(JavaScript|JS|OpenAction|Launch|EmbeddedFile)\b/.test(all)) return block("active_content");
      return pass(detected);
    }
    case "zip": {
      const z = inspectZip(b, ext);
      return z.ok ? pass(detected) : z;
    }
    case "mp4": {
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      const box = dv.getUint32(0, false);
      if (box < 8 || box > b.length) return block("corrupt_file");
      return pass(detected);
    }
    default:
      return pass(detected); // mp3 signature already matched
  }
}
