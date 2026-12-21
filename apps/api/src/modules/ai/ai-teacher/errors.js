// AI-teacher errors (steps 331-335): stable code + bn/en message.
// Messages never carry the question, answer text, provider
// material, or another learner's ids.
const M = {
  INVALID_REQUEST: ["তথ্য ঠিক নেই।", "Invalid input."],
  FORBIDDEN_ROLE: ["এই কাজের অনুমতি নেই।", "This role cannot do that."],
  CONVERSATION_NOT_FOUND: ["কথোপকথন পাওয়া যায়নি।", "Conversation not found."],
  QUOTA_EXCEEDED: ["আজকের AI শিক্ষক সীমা শেষ।", "The AI teacher limit is reached."],
  AI_TEACHER_PROVIDER_NOT_CONFIGURED: [
    "AI শিক্ষক এখন চালু নেই; ভুয়া উত্তর দেওয়া হবে না।",
    "The AI teacher is not configured; no answer will be fabricated."],
  AI_TEACHER_PROVIDER_ERROR: [
    "AI শিক্ষক এখন উত্তর দিতে পারছে না; ভুয়া উত্তর দেওয়া হবে না।",
    "The AI teacher cannot answer right now; no answer will be fabricated."],
  LESSON_SOURCE_NOT_CONFIGURED: [
    "পাঠের উৎস বাঁধা নেই; পাঠ ছাড়া উত্তর দেওয়া হবে না।",
    "No lesson source is configured; no unbound answer will be given."],
  AUDIT_UNAVAILABLE: ["অডিট লেখা যাচ্ছে না; বদল হয়নি।",
    "Audit unavailable; nothing was changed."],
  NOT_FOUND: ["পথ পাওয়া যায়নি।", "Path not found."],
  METHOD_NOT_ALLOWED: ["এই পদ্ধতি চলবে না।", "Method not allowed."],
};

export function aiTeacherErrorBody(code) {
  const [bn, en] = M[code] ?? M.INVALID_REQUEST;
  return { error: { code, message: { bn, en } } };
}
