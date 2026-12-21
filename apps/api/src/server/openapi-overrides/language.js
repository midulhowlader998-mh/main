/**
 * language core-route OpenAPI schema overrides (24 operations,
 * Wave 29). Read from server/infra-wiring.js (picks, intQuery,
 * membership-derived admin/learner actor, status map) and
 * modules/language service.js / validation.js / srs.js /
 * frames.js / kill-switch.js.
 *
 * Zero content ships: vocab/frames are admin-imported packs with
 * mandatory provenance, learners see published content only, and
 * progress/XP/streaks are counted from real attempts (the CEFR
 * figure is labelled content mastery, never certified
 * proficiency). Reads stay available while kill-switch flags are
 * off; mutations fail 503 MODULE_DISABLED. Provenance/honesty
 * rules are in the aggregator header, ../openapi-overrides.js.
 */
import {
  arr, bool, dateTime, enumOf, err, infraKillSwitchBody, int,
  jsonBody, killSwitchRecord, killSwitchSnapshot, noBody, num,
  nullableStr, obj, ok, queryParam, str,
} from "./helpers.js";

const LANGUAGE_FLAGS = ["module", "reviews", "drills", "contentImport"];
const CEFR = ["A1", "A2", "B1", "B2", "C1", "C2"];
const langCode = (description) => str({
  pattern: "^[a-z]{2,3}(-[A-Za-z]{2,4}){0,2}$",
  description: description ??
    "BCP-47-ish tag (en, bn, en-GB, zh-Hans); normalised " +
    "(primary lower, region upper, script title-case). Invalid " +
    "is 400 VALIDATION.",
});
const dateField = (description) => str({
  format: "date", pattern: "^\\d{4}-\\d{2}-\\d{2}$",
  description: description ??
    "Learner-local YYYY-MM-DD; absent/null means the server UTC " +
    "date. More than one day ahead of UTC, not a real calendar " +
    "date, or before the last activity date is 400 VALIDATION.",
});
const todayProp = { today: dateField() };
const idField = (field) => str({
  maxLength: 200,
  description: `${field}: non-blank string, <= 200 chars, else 400 VALIDATION.`,
});

const enrollment = obj(
  ["id", "tenantId", "learnerId", "languageCode",
    "sourceLanguageCode", "dailyGoalXp", "dailyNewLimit", "xp",
    "streakDays", "lastActivityDate", "createdAt", "updatedAt",
    "version"],
  {
    id: str(), tenantId: str(), learnerId: str(),
    languageCode: str(), sourceLanguageCode: str(),
    dailyGoalXp: int({ minimum: 10, maximum: 500 }),
    dailyNewLimit: int({ minimum: 1, maximum: 100 }),
    xp: int({ minimum: 0 }),
    streakDays: int({ minimum: 0 }),
    lastActivityDate: nullableStr({ format: "date" }),
    createdAt: dateTime(), updatedAt: dateTime(),
    version: int({ minimum: 1 }),
  },
);
const vocab = obj(
  ["id", "tenantId", "languageCode", "term", "meaningBn", "example",
    "exampleBn", "cefr", "skill", "source", "status", "createdBy",
    "createdAt", "updatedAt", "version"],
  {
    id: str(), tenantId: str(), languageCode: str(),
    term: str({ maxLength: 200 }),
    meaningBn: str({ maxLength: 500 }),
    example: nullableStr({ maxLength: 500 }),
    exampleBn: nullableStr({ maxLength: 500 }),
    cefr: enumOf(CEFR),
    skill: enumOf(["vocabulary", "grammar", "phrase"]),
    source: str({ maxLength: 500, description: "Mandatory provenance; content is authored/imported, never invented." }),
    status: enumOf(["draft", "published", "archived"]),
    createdBy: str(),
    createdAt: dateTime(), updatedAt: dateTime(),
    version: int({ minimum: 1 }),
  },
);
const slotDef = obj(["promptBn", "options"], {
  promptBn: nullableStr({ maxLength: 200 }),
  options: arr(obj(["value", "glossBn"], {
    value: str({ maxLength: 120 }),
    glossBn: nullableStr({ maxLength: 200 }),
  }), { minItems: 2, description: "At least 2 unique (normalised) fillers." }),
});
const frame = obj(
  ["id", "tenantId", "languageCode", "cefr", "source", "pattern",
    "glossBn", "slots", "transforms", "alternatives", "status",
    "createdBy", "createdAt", "updatedAt", "version"],
  {
    id: str(), tenantId: str(), languageCode: str(),
    cefr: enumOf(CEFR),
    source: str({ maxLength: 500 }),
    pattern: str({ maxLength: 300, description: "Sentence pattern with at least one {slot}." }),
    glossBn: nullableStr({ maxLength: 300 }),
    slots: {
      type: "object", additionalProperties: slotDef,
      description: "Exactly the slots used in pattern; unused declarations are refused.",
    },
    transforms: arr(obj(["kind", "pattern", "instructionBn", "instructionEn"], {
      kind: enumOf(["question", "negative", "past", "future", "plural", "polite", "other"]),
      pattern: str({ maxLength: 300 }),
      instructionBn: nullableStr({ maxLength: 300 }),
      instructionEn: nullableStr({ maxLength: 300 }),
    }), { description: "Kinds unique per frame; patterns use only declared slots." }),
    alternatives: arr(str({ maxLength: 300 })),
    status: enumOf(["draft", "published", "archived"]),
    createdBy: str(),
    createdAt: dateTime(), updatedAt: dateTime(),
    version: int({ minimum: 1 }),
  },
);
const card = obj(
  ["id", "tenantId", "learnerId", "enrollmentId", "vocabId",
    "languageCode", "repetitions", "easeFactor", "intervalDays",
    "dueDate", "lapses", "reviews", "lastGrade", "lastReviewedDate",
    "introducedDate", "suspended", "createdAt", "updatedAt",
    "version"],
  {
    id: str(), tenantId: str(), learnerId: str(),
    enrollmentId: str(), vocabId: str(), languageCode: str(),
    repetitions: int({ minimum: 0 }),
    easeFactor: num({ minimum: 1.3, description: "SM-2 ease, floored at 1.3." }),
    intervalDays: int({ minimum: 0 }),
    dueDate: str({ format: "date" }),
    lapses: int({ minimum: 0 }),
    reviews: int({ minimum: 0 }),
    lastGrade: { type: ["integer", "null"], minimum: 0, maximum: 5 },
    lastReviewedDate: nullableStr({ format: "date" }),
    introducedDate: str({ format: "date" }),
    suspended: bool({ description: "True once lapses reach the leech threshold (8); reset to unsuspend." }),
    createdAt: dateTime(), updatedAt: dateTime(),
    version: int({ minimum: 1 }),
  },
);
const attempt = obj(
  ["id", "tenantId", "learnerId", "enrollmentId", "languageCode",
    "type", "cardId", "frameId", "clientAttemptId", "date", "grade",
    "correct", "xpGranted", "createdAt"],
  {
    id: str(), tenantId: str(), learnerId: str(),
    enrollmentId: str(), languageCode: str(),
    type: enumOf(["review", "drill"]),
    cardId: nullableStr(), frameId: nullableStr(),
    drillId: str({ description: "Present on drill attempts only." }),
    clientAttemptId: nullableStr(),
    date: str({ format: "date" }),
    grade: { type: ["integer", "null"], minimum: 0, maximum: 5, description: "Null on drill attempts." },
    correct: bool(),
    xpGranted: int({ minimum: 0 }),
    createdAt: dateTime(),
  },
);
const contentQueryParams = [
  queryParam("languageCode", { type: "string" }, "Optional language filter; invalid tag is 400 VALIDATION."),
  queryParam("cefr", { type: "string" }, "Optional CEFR filter (A1-C2); invalid is 400 VALIDATION."),
  queryParam("status", { type: "string" },
    "Default published. Any other value needs a content-admin membership (owner/admin/manager), else 403 ADMIN_REQUIRED; an unknown status then simply matches nothing."),
  queryParam("limit", { type: "string" }, "Integer 1-100, default 50; non-integer query is 400 INVALID_QUERY, out of range 400 VALIDATION."),
  queryParam("offset", { type: "string" }, "Integer 0-1000000, default 0."),
];
const vocabProps = {
  term: str({ maxLength: 200, description: "Trimmed, 1-200 chars." }),
  meaningBn: str({ maxLength: 500, description: "Trimmed, 1-500 chars." }),
  example: { type: ["string", "null"], maxLength: 500, description: "Optional; absent/null/empty string becomes null." },
  exampleBn: { type: ["string", "null"], maxLength: 500, description: "Optional; absent/null/empty string becomes null." },
  cefr: enumOf(CEFR),
  skill: enumOf(["vocabulary", "grammar", "phrase"], {
    description: "Default \"vocabulary\" when absent or null.",
  }),
  source: str({ maxLength: 500, description: "Mandatory provenance (pack imports may supply it at pack level)." }),
};
const frameProps = {
  pattern: str({ maxLength: 300, description: "Trimmed, 1-300 chars, at least one {slot}." }),
  glossBn: { type: ["string", "null"], maxLength: 300, description: "Optional; absent/null/empty becomes null." },
  slots: {
    type: "object", additionalProperties: slotDef,
    description: "Every pattern slot declared with >= 2 unique options; no unused declarations.",
  },
  transforms: {
    type: ["array", "null"],
    items: obj(["kind", "pattern"], {
      kind: enumOf(["question", "negative", "past", "future", "plural", "polite", "other"]),
      pattern: str({ maxLength: 300 }),
      instructionBn: { type: ["string", "null"], maxLength: 300 },
      instructionEn: { type: ["string", "null"], maxLength: 300 },
    }),
    description: "Absent/null means []; kinds unique, patterns use only declared slots.",
  },
  alternatives: {
    type: ["array", "null"], items: str({ maxLength: 300 }),
    description: "Absent/null means []; accepted alternative sentences or slot patterns.",
  },
  cefr: enumOf(CEFR),
  source: str({ maxLength: 500, description: "Mandatory provenance (pack imports may supply it at pack level)." }),
};
const adminOnly = err(
  "403 ADMIN_REQUIRED — content writes need owner/admin/manager " +
  "membership; a member/viewer is a learner here.");
const disabled = (flag) => err(
  `503 MODULE_DISABLED — language ${flag} (or module) kill-switch off; reads stay available.`);
const notEnrolled = err("404 NOT_ENROLLED — enroll in that language first.");
const contentState = (label) => ({
  summary: `Publish/archive a ${label} (content admin)`,
  requestBody: noBody(),
  responses: {
    "200": ok(`Updated ${label}; repeating the same transition is allowed and bumps version.`,
      label === "vocab" ? vocab : frame),
    "403": adminOnly,
    "404": err(`404 NOT_FOUND — unknown or another tenant's ${label}.`),
    "409": err(`409 INVALID_STATE — an archived ${label} cannot be published.`),
    "503": disabled("contentImport"),
  },
});

export const LANGUAGE_OVERRIDES = Object.freeze({
  "GET /api/v1/language/health": {
    summary: "Language module health and kill-switch flags (public)",
    responses: {
      "200": ok("Module flag state; no content or learner data.", obj(
        ["module", "enabled", "flags"],
        {
          module: { type: "string", const: "language" },
          enabled: bool({ description: "The module flag only; sub-flags are in flags." }),
          flags: obj(LANGUAGE_FLAGS,
            Object.fromEntries(LANGUAGE_FLAGS.map((f) => [f, bool()]))),
        })),
    },
  },
  "POST /api/v1/language/enrollments": {
    summary: "Enroll the caller in a target language (idempotent)",
    requestBody: jsonBody({
      type: "object", required: ["languageCode"],
      properties: {
        languageCode: langCode(),
        sourceLanguageCode: langCode(
          "Default \"bn\" when absent or null; must differ from languageCode."),
        dailyGoalXp: int({ minimum: 10, maximum: 500, description: "Default 50." }),
        dailyNewLimit: int({ minimum: 1, maximum: 100, description: "Default 20." }),
      },
    }, "Learner and tenant come from the session. Re-enrolling returns the existing enrollment (created: false, 200) and ignores goal/limit fields."),
    responses: {
      "200": ok("Already enrolled; existing enrollment returned unchanged.",
        obj(["enrollment", "created"], { enrollment, created: { type: "boolean", const: false } })),
      "201": ok("Enrolled.", obj(["enrollment", "created"],
        { enrollment, created: { type: "boolean", const: true } })),
      "400": err("400 VALIDATION — language tag, source = target, or goal/limit out of range."),
      "503": disabled("module"),
    },
  },
  "GET /api/v1/language/enrollments": {
    summary: "List the caller's enrollments in the bound tenant",
    responses: {
      "200": ok("Enrollments, oldest first.", obj(["enrollments"], {
        enrollments: arr(enrollment),
      })),
    },
  },
  "PATCH /api/v1/language/enrollments/:languageCode": {
    summary: "Update daily goal / new-card limit for an enrollment",
    requestBody: jsonBody({
      type: "object",
      properties: {
        dailyGoalXp: int({ minimum: 10, maximum: 500 }),
        dailyNewLimit: int({ minimum: 1, maximum: 100 }),
      },
    }, "Absent fields keep their value; an empty body still bumps version."),
    responses: {
      "200": ok("The updated enrollment (not wrapped).", enrollment),
      "400": err("400 VALIDATION — language tag or value out of range."),
      "404": notEnrolled,
      "503": disabled("module"),
    },
  },
  "GET /api/v1/language/vocab": {
    summary: "List vocab (learners: published only)",
    parameters: contentQueryParams,
    responses: {
      "200": ok("Vocab page, CEFR then creation order.", obj(["total", "items"], {
        total: int({ minimum: 0 }), items: arr(vocab),
      })),
      "400": err("400 VALIDATION / INVALID_QUERY — language, cefr, limit or offset."),
      "403": adminOnly,
    },
  },
  "POST /api/v1/language/vocab": {
    summary: "Create a draft vocab entry (content admin)",
    requestBody: jsonBody({
      type: "object",
      required: ["languageCode", "term", "meaningBn", "cefr", "source"],
      properties: { languageCode: langCode(), ...vocabProps },
    }),
    responses: {
      "201": ok("Draft vocab; publish it before learners can see it.", vocab),
      "400": err("400 VALIDATION — field bounds, cefr, skill or missing provenance."),
      "403": adminOnly,
      "503": disabled("contentImport"),
    },
  },
  "POST /api/v1/language/vocab/:id/publish": contentState("vocab"),
  "POST /api/v1/language/vocab/:id/archive": contentState("vocab"),
  "GET /api/v1/language/frames": {
    summary: "List sentence frames (learners: published only)",
    parameters: contentQueryParams,
    responses: {
      "200": ok("Frame page, CEFR then creation order.", obj(["total", "items"], {
        total: int({ minimum: 0 }), items: arr(frame),
      })),
      "400": err("400 VALIDATION / INVALID_QUERY — language, cefr, limit or offset."),
      "403": adminOnly,
    },
  },
  "POST /api/v1/language/frames": {
    summary: "Create a draft sentence frame (content admin)",
    requestBody: jsonBody({
      type: "object",
      required: ["languageCode", "pattern", "slots", "cefr", "source"],
      properties: { languageCode: langCode(), ...frameProps },
    }),
    responses: {
      "201": ok("Draft frame; publish it before learners can drill it.", frame),
      "400": err("400 VALIDATION — pattern/slots/transforms rules, cefr or missing provenance."),
      "403": adminOnly,
      "503": disabled("contentImport"),
    },
  },
  "POST /api/v1/language/frames/:id/publish": contentState("frame"),
  "POST /api/v1/language/frames/:id/archive": contentState("frame"),
  "POST /api/v1/language/packs/import": {
    summary: "Import a content pack atomically (content admin)",
    requestBody: jsonBody({
      type: "object", required: ["languageCode", "source"],
      properties: {
        languageCode: langCode("Pack language; pinned onto every entry (entry languageCode is overwritten)."),
        source: str({ maxLength: 500, description: "Mandatory pack provenance; entries may override with their own source." }),
        publish: {
          description: "Only the JSON boolean true publishes; anything else imports as draft.",
        },
        vocab: {
          type: ["array", "null"],
          items: {
            type: "object",
            required: ["term", "meaningBn", "cefr"],
            properties: { ...vocabProps, languageCode: langCode("Ignored; the pack language wins.") },
          },
          description: "Absent/null means [].",
        },
        frames: {
          type: ["array", "null"],
          items: {
            type: "object",
            required: ["pattern", "slots", "cefr"],
            properties: { ...frameProps, languageCode: langCode("Ignored; the pack language wins.") },
          },
          description: "Absent/null means []. Combined vocab+frames must be 1-5000 entries.",
        },
      },
    }, "Every entry is validated before anything is inserted; duplicates (language + normalised term/pattern + CEFR) are skipped and counted."),
    responses: {
      "201": ok("Import counts.", obj(
        ["vocabCreated", "vocabSkipped", "framesCreated",
          "framesSkipped", "status"],
        {
          vocabCreated: int({ minimum: 0 }),
          vocabSkipped: int({ minimum: 0 }),
          framesCreated: int({ minimum: 0 }),
          framesSkipped: int({ minimum: 0 }),
          status: enumOf(["draft", "published"]),
        })),
      "400": err("400 VALIDATION — empty/oversized pack, or any entry invalid (whole pack rejected, nothing inserted)."),
      "403": adminOnly,
      "503": disabled("contentImport"),
    },
  },
  "POST /api/v1/language/cards": {
    summary: "Add a published vocab to the caller's SRS deck",
    requestBody: jsonBody({
      type: "object", required: ["vocabId"],
      properties: { vocabId: idField("vocabId"), ...todayProp },
    }),
    responses: {
      "200": ok("Already in the deck; existing card returned.",
        obj(["card", "created"], { card, created: { type: "boolean", const: false } })),
      "201": ok("Card added, due today.", obj(["card", "created"],
        { card, created: { type: "boolean", const: true } })),
      "400": err("400 VALIDATION — vocabId or today."),
      "404": err("404 NOT_FOUND (unknown, unpublished or another tenant's vocab) / NOT_ENROLLED."),
      "429": err("429 DAILY_NEW_LIMIT — today's new-card limit reached."),
      "503": disabled("reviews"),
    },
  },
  "POST /api/v1/language/cards/next": {
    summary: "Add the next published vocab up to today's new limit",
    requestBody: jsonBody({
      type: "object", required: ["languageCode"],
      properties: {
        languageCode: langCode(),
        ...todayProp,
        count: int({ minimum: 1, maximum: 100, description: "Default: the enrollment's dailyNewLimit; still capped by today's remaining room." }),
      },
    }),
    responses: {
      "201": ok("Added cards (possibly zero when the daily limit is reached or no published vocab remains).", obj(
        ["added", "cards", "dailyNewLimitReached"],
        {
          added: int({ minimum: 0 }),
          cards: arr(card),
          dailyNewLimitReached: bool({
            description: "True when today's room was filled (or already exhausted).",
          }),
        })),
      "400": err("400 VALIDATION — languageCode, today or count."),
      "404": notEnrolled,
      "503": disabled("reviews"),
    },
  },
  "GET /api/v1/language/cards/due": {
    summary: "Due SRS queue with prompt and answer (read)",
    parameters: [
      queryParam("languageCode", { type: "string" }, "Required language tag."),
      queryParam("today", { type: "string" }, "Learner-local YYYY-MM-DD; absent means server UTC date."),
      queryParam("limit", { type: "string" }, "Integer 1-100, default 50."),
    ],
    responses: {
      "200": ok("Due cards (suspended excluded), earliest due first. Stays available while reviews are kill-switched.", obj(
        ["totalDue", "items"],
        {
          totalDue: int({ minimum: 0 }),
          items: arr(obj(["card", "prompt", "answer"], {
            card,
            prompt: {
              oneOf: [{ type: "null" }, obj(["term", "example", "cefr", "skill"], {
                term: str(), example: nullableStr(),
                cefr: enumOf(CEFR),
                skill: enumOf(["vocabulary", "grammar", "phrase"]),
              })],
              description: "Null only if the vocab row vanished.",
            },
            answer: {
              oneOf: [{ type: "null" }, obj(["meaningBn", "exampleBn"], {
                meaningBn: str(), exampleBn: nullableStr(),
              })],
            },
          })),
        })),
      "400": err("400 VALIDATION / INVALID_QUERY — languageCode, today or limit."),
      "404": notEnrolled,
    },
  },
  "POST /api/v1/language/cards/:id/review": {
    summary: "Grade an SRS card (SM-2); XP pays once per card per day",
    requestBody: jsonBody({
      type: "object", required: ["grade"],
      properties: {
        grade: {
          description: "Integer 0-5 or \"again\"/\"hard\"/\"good\"/\"easy\" (mapped 1/3/4/5); anything else is 400 VALIDATION. Below 3 lapses and re-dues today.",
          oneOf: [
            { type: "integer", minimum: 0, maximum: 5 },
            { type: "string", enum: ["again", "hard", "good", "easy"] },
          ],
        },
        ...todayProp,
        clientAttemptId: {
          type: ["string", "null"], maxLength: 200,
          description: "Optional idempotency id: same id + same card/grade replays the stored result; same id + different review is 409 IDEMPOTENCY_CONFLICT.",
        },
      },
    }),
    responses: {
      "200": ok("Graded card and XP actually granted (daily cap 300 by default).", obj(
        ["card", "grade", "correct", "xpGranted", "leech",
          "streakDays", "totalXp"],
        {
          card,
          grade: int({ minimum: 0, maximum: 5 }),
          correct: bool({ description: "grade >= 3." }),
          xpGranted: int({ minimum: 0, description: "0 on a same-day re-review or when the daily cap is hit." }),
          leech: bool({ description: "True when this grade suspended the card (8 lapses)." }),
          streakDays: int({ minimum: 0 }),
          totalXp: int({ minimum: 0 }),
        })),
      "400": err("400 VALIDATION — grade, today (incl. before last activity/review), or clientAttemptId."),
      "404": err("404 NOT_FOUND (not the caller's card) / NOT_ENROLLED."),
      "409": err("409 CARD_SUSPENDED (reset first) / IDEMPOTENCY_CONFLICT."),
      "503": disabled("reviews"),
    },
  },
  "POST /api/v1/language/cards/:id/reset": {
    summary: "Unsuspend a leech card and restart its schedule",
    requestBody: jsonBody({ type: "object", properties: { ...todayProp } }),
    responses: {
      "200": ok("The reset card (not wrapped), due today.", card),
      "400": err("400 VALIDATION — today."),
      "404": err("404 NOT_FOUND — not the caller's card."),
      "503": disabled("reviews"),
    },
  },
  "POST /api/v1/language/drills": {
    summary: "Start a sentence-frame drill (expected answer stays server-side)",
    requestBody: jsonBody({
      type: "object", required: ["frameId"],
      properties: {
        frameId: idField("frameId"),
        ...todayProp,
        kind: enumOf(["substitution", "transform"], {
          description: "Default \"substitution\" when absent; an explicit null or other value is 400 VALIDATION.",
        }),
        transformKind: {
          type: ["string", "null"],
          description: "For kind transform: which authored transform (question/negative/past/future/plural/polite/other); absent/null picks the first. Ignored for substitution. No such transform is 404 NO_TRANSFORM.",
        },
      },
    }),
    responses: {
      "201": ok("Drill prompt with randomly picked slot fillers; the expected sentence is never returned before answering.", obj(
        ["drillId", "frameId", "kind", "date", "prompt"],
        {
          drillId: str(), frameId: str(),
          kind: enumOf(["substitution", "transform"]),
          date: str({ format: "date" }),
          prompt: {
            oneOf: [
              obj(["pattern", "glossBn", "slots"], {
                pattern: str(), glossBn: nullableStr(),
                slots: { type: "object", additionalProperties: obj(
                  ["value", "glossBn", "promptBn"],
                  { value: str(), glossBn: nullableStr(), promptBn: nullableStr() }) },
              }),
              obj(["baseSentence", "transformKind", "instructionBn",
                "instructionEn", "slots"], {
                baseSentence: str(),
                transformKind: enumOf(["question", "negative", "past", "future", "plural", "polite", "other"]),
                instructionBn: nullableStr(),
                instructionEn: nullableStr(),
                slots: { type: "object", additionalProperties: obj(
                  ["value", "glossBn", "promptBn"],
                  { value: str(), glossBn: nullableStr(), promptBn: nullableStr() }) },
              }),
            ],
          },
        })),
      "400": err("400 VALIDATION — frameId, today or kind."),
      "404": err("404 NOT_FOUND (unknown/unpublished frame) / NOT_ENROLLED / NO_TRANSFORM."),
      "503": disabled("drills"),
    },
  },
  "POST /api/v1/language/drills/:id/submit": {
    summary: "Submit a drill answer; XP pays once per frame per day",
    requestBody: jsonBody({
      type: "object", required: ["answer"],
      properties: {
        answer: str({
          maxLength: 500,
          description: "Trimmed, 1-500 chars. Compared case/punctuation/whitespace-insensitively against the authored expected sentence and alternatives — not free-text grading.",
        }),
        ...todayProp,
        clientAttemptId: {
          type: ["string", "null"], maxLength: 200,
          description: "Optional idempotency id: same id + same drill replays the stored result; same id + different drill is 409 IDEMPOTENCY_CONFLICT.",
        },
      },
    }),
    responses: {
      "200": ok("Verdict with the expected sentence now revealed.", obj(
        ["drillId", "frameId", "kind", "correct", "expected",
          "xpGranted", "streakDays", "totalXp"],
        {
          drillId: str(), frameId: str(),
          kind: enumOf(["substitution", "transform"]),
          correct: bool(),
          expected: str(),
          xpGranted: int({ minimum: 0, description: "8 correct / 2 wrong on the first drill of this frame today, else 0 (daily cap applies)." }),
          streakDays: int({ minimum: 0 }),
          totalXp: int({ minimum: 0 }),
        })),
      "400": err("400 VALIDATION — answer, today or clientAttemptId."),
      "404": err("404 NOT_FOUND (not the caller's drill) / NOT_ENROLLED."),
      "409": err("409 ALREADY_ANSWERED / IDEMPOTENCY_CONFLICT."),
      "503": disabled("drills"),
    },
  },
  "GET /api/v1/language/progress": {
    summary: "Counted progress: XP, streak, cards, CEFR content mastery",
    parameters: [
      queryParam("languageCode", { type: "string" }, "Required language tag."),
      queryParam("today", { type: "string" }, "Learner-local YYYY-MM-DD; absent means server UTC date."),
    ],
    responses: {
      "200": ok("Progress counted from real attempts; cefrContentMastery is catalogue mastery, not a proficiency certificate.", obj(
        ["languageCode", "sourceLanguageCode", "totalXp", "level",
          "xpIntoLevel", "xpForNextLevel", "streakDays",
          "lastActivityDate", "today", "lifetime", "cards",
          "catalogue", "cefr", "cefrContentMastery"],
        {
          languageCode: str(), sourceLanguageCode: str(),
          totalXp: int({ minimum: 0 }),
          level: int({ minimum: 1 }),
          xpIntoLevel: int({ minimum: 0 }),
          xpForNextLevel: int({ minimum: 1 }),
          streakDays: int({ minimum: 0 }),
          lastActivityDate: nullableStr({ format: "date" }),
          today: obj(
            ["date", "attempts", "correct", "accuracyPercent", "xp",
              "reviews", "drills", "dailyGoalXp", "goalMet",
              "dailyXpCap"],
            {
              date: str({ format: "date" }),
              attempts: int({ minimum: 0 }),
              correct: int({ minimum: 0 }),
              accuracyPercent: { type: ["integer", "null"], minimum: 0, maximum: 100, description: "Null when no attempts (never a fake 0/100)." },
              xp: int({ minimum: 0 }),
              reviews: int({ minimum: 0 }),
              drills: int({ minimum: 0 }),
              dailyGoalXp: int({ minimum: 10, maximum: 500 }),
              goalMet: bool(),
              dailyXpCap: int({ minimum: 0 }),
            }),
          lifetime: obj(["attempts", "correct", "accuracyPercent", "xp"], {
            attempts: int({ minimum: 0 }),
            correct: int({ minimum: 0 }),
            accuracyPercent: { type: ["integer", "null"], minimum: 0, maximum: 100 },
            xp: int({ minimum: 0 }),
          }),
          cards: obj(
            ["inDeck", "new", "learning", "mature", "leechSuspended",
              "dueToday", "newIntroducedToday", "dailyNewLimit"],
            {
              inDeck: int({ minimum: 0 }), new: int({ minimum: 0 }),
              learning: int({ minimum: 0 }), mature: int({ minimum: 0, description: "Interval >= 21 days." }),
              leechSuspended: int({ minimum: 0 }),
              dueToday: int({ minimum: 0 }),
              newIntroducedToday: int({ minimum: 0 }),
              dailyNewLimit: int({ minimum: 1, maximum: 100 }),
            }),
          catalogue: obj(["publishedVocab", "publishedFrames", "masteryPercent"], {
            publishedVocab: int({ minimum: 0 }),
            publishedFrames: int({ minimum: 0 }),
            masteryPercent: int({ minimum: 0, maximum: 100 }),
          }),
          cefr: arr(obj(["level", "published", "mature", "masteryPercent"], {
            level: enumOf(CEFR),
            published: int({ minimum: 0 }),
            mature: int({ minimum: 0 }),
            masteryPercent: int({ minimum: 0, maximum: 100 }),
          }), { minItems: 6, maxItems: 6 }),
          cefrContentMastery: {
            type: ["string", "null"], enum: [...CEFR, null],
            description: "Highest level whose whole ladder is >= 80% mature published content; null until A1 is mastered.",
          },
        })),
      "400": err("400 VALIDATION — languageCode or today."),
      "404": notEnrolled,
    },
  },
  "GET /api/v1/language/attempts": {
    summary: "List the caller's attempts, newest first",
    parameters: [
      queryParam("languageCode", { type: "string" }, "Optional language filter."),
      queryParam("limit", { type: "string" }, "Integer 1-100, default 50."),
      queryParam("offset", { type: "string" }, "Integer 0-1000000, default 0."),
    ],
    responses: {
      "200": ok("Attempt page (stored replay results are not included).", obj(
        ["total", "items"],
        { total: int({ minimum: 0 }), items: arr(attempt) })),
      "400": err("400 VALIDATION / INVALID_QUERY — languageCode, limit or offset."),
    },
  },
  "GET /api/v1/language/kill-switch": {
    summary: "Language kill-switch snapshot (ops)",
    responses: {
      "200": ok("Flags and history; reads stay available while off.", killSwitchSnapshot(LANGUAGE_FLAGS)),
    },
  },
  "POST /api/v1/language/kill-switch": {
    summary: "Toggle a language kill-switch flag (ops)",
    requestBody: infraKillSwitchBody(LANGUAGE_FLAGS),
    responses: {
      "200": ok("The recorded change.", killSwitchRecord(LANGUAGE_FLAGS)),
      "400": err("400 INVALID_FIELD (value not boolean) / UNKNOWN_FLAG / REASON_REQUIRED (disabling without a reason)."),
    },
  },
});
