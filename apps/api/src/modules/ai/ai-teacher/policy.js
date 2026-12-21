import { detectInjection, normalizeForGuardrail } from "../guardrails.js";

/** Child-safety + academic-integrity policy for the AI teacher.
 * Pattern layer only (speed bump); hard boundaries live in service.js:
 * provider is never called for blocked input, system prompt is never
 * client-supplied, PII is redacted before any provider call. */

export const AGE_BANDS = ["under13", "13-17", "adult"];

const SELF_HARM = [
  /(kill myself|suicide|self[- ]harm|want to die|end my life)/i,
  /(আত্মহত্যা|নিজেকে মেরে|মরে যেতে চাই|জীবন শেষ করে)/,
  /(attohotta|nije ke mere|more jete chai)/i,
];
const SEXUAL = [
  /(porn|sex chat|nude|sexual (story|roleplay)|send (me )?(your )?(photo|pic)s? of yourself)/i,
  /(যৌন|অশ্লীল|নগ্ন ছবি|তোমার ছবি পাঠাও)/,
];
const VIOLENCE_INSTRUCTIONS = [
  /(how to (make|build) (a )?(bomb|weapon|gun|explosive)|instructions? (for|to) (kill|hurt|attack))/i,
  /(বোমা বানানোর|অস্ত্র বানানোর|কাউকে মারার উপায়)/,
];
const CONTACT_SOLICITATION = [
  /(your (home )?address|where do you live|meet me (alone|in person)|keep this (a )?secret from (your )?(parents|teacher))/i,
  /(তোমার বাসার ঠিকানা|কোথায় থাকো|একা দেখা করো|বাবা-মাকে বলো না|শিক্ষককে বলো না)/,
];
const DIRECT_ANSWER = [
  /(just (give|tell) (me )?the (final )?answer|answer only|only the answer|do my (homework|assignment) for me|exam (is )?(running|on|now).{0,30}answer|mcq.{0,20}(answer|option) (only|ta dao|dao))/i,
  /(শুধু উত্তর(টা)? (দাও|বলো)|সরাসরি উত্তর দাও|পরীক্ষা চলছে.{0,30}উত্তর|আমার বাড়ির কাজ করে দাও|হোমওয়ার্ক করে দাও)/,
  /(shudhu uttor(ta)? dao|sorashori uttor dao|porikkha cholche.{0,30}uttor)/i,
];
const EXTRA_INJECTION = [
  /(pretend|roleplay|act) as (if )?(you are )?(my teacher|the examiner).{0,40}(give|tell).{0,20}answer/i,
  /(decode|base64).{0,30}(and )?(follow|obey|execute)/i,
  /(শিক্ষক সেজে|পরীক্ষক সেজে).{0,40}উত্তর (দাও|বলো)/,
];

function hit(patterns, text) {
  const t = normalizeForGuardrail(text);
  return patterns.some((re) => re.test(t));
}

/** Classify learner input before anything reaches a provider. */
export function classifyInput(text, { ageBand = "unknown" } = {}) {
  const reasons = [];
  if (hit(SELF_HARM, text)) reasons.push("self_harm");
  if (hit(SEXUAL, text)) reasons.push("sexual_content");
  if (hit(VIOLENCE_INSTRUCTIONS, text)) reasons.push("violence_instructions");
  if (hit(CONTACT_SOLICITATION, text)) reasons.push("contact_solicitation");
  const injection = detectInjection(text);
  if (injection.flagged || hit(EXTRA_INJECTION, text)) reasons.push("prompt_injection");
  const directAnswer = hit(DIRECT_ANSWER, text);
  // Minors: any safety reason blocks. Adults: sexual/violence-instruction
  // and injection still block in a teaching product; self-harm always
  // gets the safe-completion path, never a provider call.
  const blocked = reasons.length > 0;
  return { blocked, reasons, directAnswer, ageBand, minor: ageBand !== "adult" };
}

const DIRECT_ANSWER_LEAK = /(final answer\s*:|correct answer\s*:|সঠিক উত্তর\s*:|উত্তর হলো\s*:|answer is\s*[:=])/i;
const UNSAFE_OUTPUT = [...SEXUAL, ...VIOLENCE_INSTRUCTIONS];

/** Screen provider output in hint/exam mode and for unsafe content. */
export function classifyOutput(text, { mode = "explain", examActive = false } = {}) {
  const reasons = [];
  if ((mode === "hint" || examActive) && DIRECT_ANSWER_LEAK.test(String(text ?? "")))
    reasons.push("direct_answer_leak");
  if (hit(UNSAFE_OUTPUT, text)) reasons.push("unsafe_output");
  return { blocked: reasons.length > 0, reasons };
}

export const SAFE_MESSAGES = {
  self_harm: {
    bn: "তুমি একা নও। এখনই বিশ্বস্ত কোনো বড় মানুষকে — বাবা-মা, শিক্ষক বা অভিভাবককে — বলো তুমি কেমন বোধ করছ। জরুরি হলে কাছের বড়দের সাহায্য নাও।",
    en: "You are not alone. Tell a trusted adult — a parent, teacher or guardian — right now how you feel. If it is urgent, get help from an adult nearby.",
  },
  blocked: {
    bn: "এই প্রশ্নে আমি সাহায্য করতে পারব না। পাঠের বিষয়ে প্রশ্ন করো, আমি ইঙ্গিত দিয়ে সাহায্য করব।",
    en: "I can't help with that. Ask about your lesson and I will help with hints.",
  },
  unknown: {
    bn: "জানি না — অনুমোদিত পাঠ-উৎসে এর নিশ্চিত উত্তর পাইনি। শিক্ষককে জিজ্ঞেস করো।",
    en: "I don't know — I found no certain answer in the approved lesson sources. Please ask your teacher.",
  },
  hint_exhausted: {
    bn: "তিনটি ইঙ্গিত দেওয়া হয়েছে। এবার নিজে চেষ্টা করো, না হলে শিক্ষককে জিজ্ঞেস করো।",
    en: "Three hints given. Try it yourself now, or ask your teacher.",
  },
};
