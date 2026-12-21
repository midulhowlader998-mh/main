import { fail } from "../errors.js";
import { parseFilename } from "../validation.js";

// ধাপ 81 Architect সিদ্ধান্ত: কোন প্রসঙ্গে কোন ধরন ও কত আকার চলবে তা
// এখানেই স্থির; caller প্রসঙ্গ বেছে নেয়, সীমা বাড়াতে পারে না। বিদ্যমান
// files/validation.js-এর allowlist ও per-type cap এর উপরেই প্রসঙ্গ-সীমা
// বসে (কমতে পারে, বাড়তে পারে না)।
const MB = 1024 * 1024;
export const UPLOAD_CONTEXTS = Object.freeze({
  profile_photo: Object.freeze({
    extensions: Object.freeze(["png", "jpg", "jpeg", "webp"]),
    maxBytes: 5 * MB, visibilities: Object.freeze(["private", "tenant"]),
    label: Object.freeze({ bn: "প্রোফাইল ছবি", en: "Profile photo" }),
  }),
  document: Object.freeze({
    extensions: Object.freeze(["pdf", "txt", "md", "csv", "json", "docx", "xlsx", "pptx"]),
    maxBytes: 25 * MB, visibilities: Object.freeze(["private", "tenant"]),
    label: Object.freeze({ bn: "নথি", en: "Document" }),
  }),
  attachment: Object.freeze({
    extensions: Object.freeze(["png", "jpg", "jpeg", "gif", "webp", "pdf", "txt", "md", "csv", "json", "docx", "xlsx"]),
    maxBytes: 25 * MB, visibilities: Object.freeze(["private", "tenant"]),
    label: Object.freeze({ bn: "সংযুক্তি", en: "Attachment" }),
  }),
  course_material: Object.freeze({
    extensions: Object.freeze(["pdf", "txt", "md", "csv", "json", "docx", "xlsx", "pptx", "zip", "mp3", "mp4", "png", "jpg", "jpeg", "webp"]),
    maxBytes: 100 * MB, visibilities: Object.freeze(["private", "tenant"]),
    label: Object.freeze({ bn: "পাঠ্য উপকরণ", en: "Course material" }),
  }),
  media: Object.freeze({
    extensions: Object.freeze(["mp3", "mp4", "png", "jpg", "jpeg", "gif", "webp"]),
    maxBytes: 50 * MB, visibilities: Object.freeze(["private", "tenant"]),
    label: Object.freeze({ bn: "মাধ্যম ফাইল", en: "Media file" }),
  }),
});
export const UPLOAD_CONTEXT_NAMES = Object.freeze(Object.keys(UPLOAD_CONTEXTS));

export function contextPolicy(context) {
  const p = UPLOAD_CONTEXTS[context];
  if (!p) fail("UPLOAD_CONTEXT_INVALID",
    `context must be one of ${UPLOAD_CONTEXT_NAMES.join(", ")}`, { statusCode: 422 });
  return p;
}

// Declaration check against the context BEFORE any record or storage write,
// so a refused upload leaves nothing behind.
export function validateContextDeclaration({ context, filename, sizeBytes, visibility = "private" } = {}) {
  const policy = contextPolicy(context);
  const { filename: name, extension } = parseFilename(filename);
  if (!policy.extensions.includes(extension))
    fail("CONTEXT_TYPE_NOT_ALLOWED",
      `.${extension} files are not allowed in the ${context} context`,
      { statusCode: 422, details: { context, extension, allowed: [...policy.extensions] } });
  if (!Number.isInteger(sizeBytes) || sizeBytes < 1)
    fail("SIZE_INVALID", "sizeBytes must be a positive integer (empty files are rejected)",
      { statusCode: 422 });
  if (sizeBytes > policy.maxBytes)
    fail("CONTEXT_SIZE_EXCEEDED",
      `file is ${sizeBytes} bytes; limit for ${context} is ${policy.maxBytes} bytes`,
      { statusCode: 413, details: { context, sizeBytes, limitBytes: policy.maxBytes } });
  if (!policy.visibilities.includes(visibility))
    fail("VISIBILITY_INVALID", `visibility must be one of ${policy.visibilities.join(", ")}`,
      { statusCode: 422 });
  return { context, filename: name, extension, sizeBytes, visibility, policy };
}

export function contextCatalogue(locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  return UPLOAD_CONTEXT_NAMES.map((name) => {
    const p = UPLOAD_CONTEXTS[name];
    return { context: name, label: p.label[lang], extensions: [...p.extensions],
             accept: p.extensions.map((e) => `.${e}`).join(","),
             maxBytes: p.maxBytes, visibilities: [...p.visibilities] };
  });
}
