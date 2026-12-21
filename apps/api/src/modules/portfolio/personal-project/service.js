import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";

/**
 * Steps 461-465 personal project. Private by default: there is no public
 * visibility, public listing, feed or advertising path in this module.
 * Visibility is derived only from explicit, revocable shares or a
 * view-only link whose token is stored hashed and shown once. Progress is
 * counted from real tasks (no tasks => 0 of 0, 0%); collaborators exist
 * only as verified explicit shares. In-memory reference store; the
 * migration is the durable model and is not applied to a live database.
 */
export const PROJECT_STATES = Object.freeze(["active", "paused", "completed", "archived"]);
const TRANSITIONS = {
  active: ["paused", "completed", "archived"],
  paused: ["active", "completed", "archived"],
  completed: ["active", "archived"],
  archived: ["active"],
};
const FORBIDDEN = ["ownerId", "visibility", "isPublic", "public", "progress", "progressPercent",
  "collaborators", "shares", "views", "likes", "followers", "price", "revenue", "published",
  "linkToken", "tokenHash", "deleted", "ownerClosed", "scanStatus", "verified"];
const AUDIT_TEXT = {
  created: ["প্রজেক্ট তৈরি হয়েছে।", "Project created."],
  updated: ["প্রজেক্ট বদলানো হয়েছে।", "Project updated."],
  status_changed: ["প্রজেক্টের অবস্থা বদলানো হয়েছে।", "Project status changed."],
  task_added: ["কাজ যোগ হয়েছে।", "Task added."],
  task_updated: ["কাজ বদলানো হয়েছে।", "Task updated."],
  task_removed: ["কাজ সরানো হয়েছে।", "Task removed."],
  attachment_added: ["ফাইল সংযুক্ত হয়েছে।", "File attached."],
  shared: ["নির্দিষ্ট ব্যক্তির সঙ্গে ভাগ করা হয়েছে।", "Shared with a named person."],
  share_revoked: ["ভাগ প্রত্যাহার করা হয়েছে।", "Sharing revoked."],
  link_created: ["সীমিত লিংক তৈরি হয়েছে।", "Limited link created."],
  link_revoked: ["সীমিত লিংক প্রত্যাহার করা হয়েছে।", "Limited link revoked."],
  deleted: ["প্রজেক্ট মুছে ফেলা হয়েছে।", "Project deleted."],
  restored: ["প্রজেক্ট ফিরিয়ে আনা হয়েছে।", "Project restored."],
  purged: ["মুছে ফেলা প্রজেক্টের বিষয়বস্তু স্থায়ীভাবে সরানো হয়েছে।", "Deleted project content permanently purged."],
  exported: ["মালিক নিজের তথ্য রপ্তানি করেছেন।", "Owner exported their data."],
  owner_closed: ["মালিকের হিসাব বন্ধ হওয়ায় সব ভাগ প্রত্যাহার হয়েছে।", "All sharing revoked because the owner account closed."],
  owner_reopened: ["মালিকের হিসাব আবার খুলেছে; পুরোনো ভাগ ফেরেনি।", "Owner account reopened; old sharing was not restored."],
};
const MIME = {
  "application/pdf": ["pdf"], "image/png": ["png"], "image/jpeg": ["jpg", "jpeg"],
  "image/webp": ["webp"], "text/plain": ["txt"], "text/markdown": ["md"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["docx"],
};
const isStr = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const hash = (s) => createHash("sha256").update(s).digest("hex");

export function createPersonalProjectService(options = {}) {
  const projects = new Map(); const idem = new Map(); const audit = [];
  const counters = new Map(); let seq = 0; let enabled = options.enabled !== false;
  const limits = { projectsPerOwner: 200, tasksPerProject: 500, sharesPerProject: 20,
    attachmentsPerProject: 50, createsPerActor: 300, sharesPerActor: 200, ...(options.limits ?? {}) };
  const idFactory = options.idFactory ?? (() => randomUUID());
  const tokenFactory = options.tokenFactory ?? (() => `${randomUUID()}.${randomUUID()}`);
  const key = (t, id) => `${t}\0${id}`;

  function auth(input) {
    if (!isStr(input?.tenantId, 128) || !isStr(input?.actorId, 128)) fail("VALIDATION", "tenant/actor required");
    return { tenantId: input.tenantId, actorId: input.actorId };
  }
  function rejectForbidden(input, allowedExtra = []) {
    for (const f of FORBIDDEN) if (f in (input ?? {}) && !allowedExtra.includes(f)) fail("FORBIDDEN_FIELD", f);
  }
  function requireEnabled() { if (!enabled) fail("MODULE_DISABLED", "disabled", 503); }
  function bump(kind, tenantId, actorId, cap) {
    const k = `${kind}\0${tenantId}\0${actorId}`; const n = (counters.get(k) ?? 0) + 1;
    if (n > cap) fail("RATE_LIMITED", kind, 429); counters.set(k, n);
  }
  function log(p, action, actorId) {
    const [bn, en] = AUDIT_TEXT[action];
    audit.push({ seq: ++seq, tenantId: p.tenantId, projectId: p.id, action, actorId, messageBn: bn, messageEn: en });
  }
  function texts(input, cur = {}) {
    const out = {
      titleBn: input.titleBn !== undefined ? clean(input.titleBn) : (cur.titleBn ?? null),
      titleEn: input.titleEn !== undefined ? clean(input.titleEn) : (cur.titleEn ?? null),
      goalBn: input.goalBn !== undefined ? clean(input.goalBn) : (cur.goalBn ?? null),
      goalEn: input.goalEn !== undefined ? clean(input.goalEn) : (cur.goalEn ?? null),
      noteBn: input.noteBn !== undefined ? clean(input.noteBn) : (cur.noteBn ?? null),
      noteEn: input.noteEn !== undefined ? clean(input.noteEn) : (cur.noteEn ?? null),
    };
    if (!out.titleBn && !out.titleEn) fail("VALIDATION", "title required");
    for (const [f, max] of [["titleBn", 120], ["titleEn", 120], ["goalBn", 1000], ["goalEn", 1000], ["noteBn", 20000], ["noteEn", 20000]])
      if (out[f] && out[f].length > max) fail("VALIDATION", `${f} too long`);
    return out;
  }
  function roleOf(p, actorId) {
    if (p.ownerId === actorId) return "owner";
    const s = p.shares.find((x) => x.userId === actorId && x.active);
    return s ? (s.permission === "edit" ? "editor" : "viewer") : null;
  }
  function find(tenantId, id) {
    const p = projects.get(key(tenantId, id));
    if (!p || p.purged) fail("NOT_FOUND", "project", 404);
    return p;
  }
  function access(input, need = "view") {
    const { tenantId, actorId } = auth(input); const p = find(tenantId, input.projectId);
    const role = roleOf(p, actorId);
    // Outsider / other tenant / revoked: existence is not revealed.
    if (!role || (p.deleted && role !== "owner")) fail("NOT_FOUND", "project", 404);
    if (need === "owner" && role !== "owner") fail("FORBIDDEN", "owner only", 403);
    if (need === "edit" && role === "viewer") fail("FORBIDDEN", "view only", 403);
    return { p, role, tenantId, actorId };
  }
  function checkVersion(p, input) {
    if (input.expectedVersion !== undefined && input.expectedVersion !== p.version) fail("VERSION_CONFLICT", "version", 409);
  }
  function requireWritable(p) {
    requireEnabled();
    if (p.ownerClosed) fail("OWNER_CLOSED", "owner closed", 403);
    if (p.deleted || p.status === "archived" || p.status === "completed") fail("INVALID_STATE", p.status, 409);
  }
  function progress(p) {
    const total = p.tasks.length; const completed = p.tasks.filter((t) => t.done).length;
    return { completed, total, percent: total === 0 ? 0 : Math.round((completed / total) * 100) };
  }
  function view(p, role) {
    const activeShares = p.shares.filter((s) => s.active);
    return {
      id: p.id, ownerId: role === "link_viewer" ? null : p.ownerId, role,
      titleBn: p.titleBn, titleEn: p.titleEn, goalBn: p.goalBn, goalEn: p.goalEn,
      noteBn: p.noteBn, noteEn: p.noteEn, status: p.deleted ? "deleted" : p.status,
      visibility: p.linkHash ? "link_limited" : activeShares.length ? "shared" : "private",
      progress: progress(p), version: p.version,
      tasks: p.tasks.map((t) => ({ ...t })),
      attachments: p.attachments.map((a) => ({ ...a, downloadAllowed: a.scanStatus === "verified_clean" })),
      // Only the owner sees who it is shared with; no invented collaborators.
      shares: role === "owner" ? activeShares.map((s) => ({ userId: s.userId, permission: s.permission })) : [],
      hasLink: role === "owner" ? Boolean(p.linkHash) : undefined,
      capabilities: role === "owner" ? ["edit", "share", "revoke", "export", "delete", "archive"]
        : role === "editor" ? ["edit", "add_task"] : [],
    };
  }

  async function createProject(input = {}) {
    const { tenantId, actorId } = auth(input); rejectForbidden(input); requireEnabled();
    if (input.idempotencyKey !== undefined && !isStr(input.idempotencyKey, 128)) fail("VALIDATION", "idempotencyKey");
    const ik = input.idempotencyKey ? key(tenantId, `${actorId}\0${input.idempotencyKey}`) : null;
    if (ik && idem.has(ik)) { const p = find(tenantId, idem.get(ik)); return view(p, "owner"); }
    bump("create", tenantId, actorId, limits.createsPerActor);
    const mine = [...projects.values()].filter((p) => p.tenantId === tenantId && p.ownerId === actorId && !p.deleted && !p.purged);
    if (mine.length >= limits.projectsPerOwner) fail("RATE_LIMITED", "project cap", 429);
    const p = { tenantId, id: idFactory(), ownerId: actorId, ...texts(input), status: "active",
      tasks: [], attachments: [], shares: [], linkHash: null, version: 1, deleted: false, purged: false, ownerClosed: false };
    projects.set(key(tenantId, p.id), p); if (ik) idem.set(ik, p.id); log(p, "created", actorId);
    return view(p, "owner"); // duplicate titles are allowed; identity is the id
  }

  function listProjects(input = {}) {
    const { tenantId, actorId } = auth(input);
    if (input.status !== undefined && !PROJECT_STATES.includes(input.status)) fail("VALIDATION", "status");
    const q = clean(input.query)?.toLowerCase();
    const match = (p) => !p.deleted && !p.purged && (!input.status || p.status === input.status)
      && (!q || [p.titleBn, p.titleEn, p.goalBn, p.goalEn].some((v) => v?.toLowerCase().includes(q)));
    const all = [...projects.values()].filter((p) => p.tenantId === tenantId && match(p));
    return {
      own: all.filter((p) => p.ownerId === actorId).map((p) => view(p, "owner")),
      sharedWithMe: all.filter((p) => p.ownerId !== actorId && roleOf(p, actorId)).map((p) => view(p, roleOf(p, actorId))),
    };
  }

  function getProject(input = {}) { const { p, role } = access(input); return view(p, role); }

  function updateProject(input = {}) {
    const { p, role, actorId } = access(input, "edit"); rejectForbidden(input); checkVersion(p, input);
    const contentEdit = ["titleBn", "titleEn", "goalBn", "goalEn", "noteBn", "noteEn"].some((f) => input[f] !== undefined);
    if (contentEdit) requireWritable(p);
    else { requireEnabled(); if (p.ownerClosed) fail("OWNER_CLOSED", "owner closed", 403); if (p.deleted) fail("INVALID_STATE", "deleted", 409); }
    if (input.status !== undefined) {
      if (role !== "owner") fail("FORBIDDEN", "status is owner only", 403);
      if (!PROJECT_STATES.includes(input.status) || !(TRANSITIONS[p.status] ?? []).includes(input.status))
        fail("INVALID_STATE", `${p.status} -> ${input.status}`, 409);
    }
    Object.assign(p, texts(input, p));
    if (input.status !== undefined) { p.status = input.status; log(p, "status_changed", actorId); }
    p.version += 1; log(p, "updated", actorId); return view(p, role);
  }

  function addTask(input = {}) {
    const { p, role, actorId } = access(input, "edit"); rejectForbidden(input); requireWritable(p);
    const titleBn = clean(input.titleBn); const titleEn = clean(input.titleEn);
    if ((!titleBn && !titleEn) || (titleBn?.length ?? 0) > 200 || (titleEn?.length ?? 0) > 200) fail("VALIDATION", "task title");
    if (p.tasks.length >= limits.tasksPerProject) fail("RATE_LIMITED", "task cap", 429);
    const task = { id: idFactory(), titleBn, titleEn, done: false, createdBy: actorId, completedBy: null };
    p.tasks.push(task); p.version += 1; log(p, "task_added", actorId);
    return { task: { ...task }, progress: progress(p) };
  }
  function updateTask(input = {}) {
    const { p, actorId } = access(input, "edit"); rejectForbidden(input); requireWritable(p);
    const task = p.tasks.find((t) => t.id === input.taskId); if (!task) fail("NOT_FOUND", "task", 404);
    if (input.remove === true) {
      p.tasks = p.tasks.filter((t) => t.id !== task.id); p.version += 1; log(p, "task_removed", actorId);
      return { removed: true, progress: progress(p) };
    }
    if (input.titleBn !== undefined || input.titleEn !== undefined) {
      const titleBn = input.titleBn !== undefined ? clean(input.titleBn) : task.titleBn;
      const titleEn = input.titleEn !== undefined ? clean(input.titleEn) : task.titleEn;
      if (!titleBn && !titleEn) fail("VALIDATION", "task title");
      task.titleBn = titleBn; task.titleEn = titleEn;
    }
    if (input.done !== undefined) {
      if (typeof input.done !== "boolean") fail("VALIDATION", "done");
      task.done = input.done; task.completedBy = input.done ? actorId : null;
    }
    p.version += 1; log(p, "task_updated", actorId);
    return { task: { ...task }, progress: progress(p) };
  }

  async function addAttachment(input = {}) {
    const { p, actorId } = access(input, "edit"); rejectForbidden(input); requireWritable(p);
    if (p.attachments.length >= limits.attachmentsPerProject) fail("RATE_LIMITED", "attachment cap", 429);
    const fileName = clean(input.fileName); const mime = clean(input.mimeType);
    if (!fileName || fileName.includes("/") || fileName.includes("\\") || fileName.includes("..")
      || !isStr(input.fileRef, 256) || /:\/\//.test(input.fileRef)
      || !Number.isInteger(input.sizeBytes) || input.sizeBytes <= 0 || input.sizeBytes > 10 * 1024 * 1024
      || !MIME[mime]) fail("ATTACHMENT_REJECTED", "file metadata", 422);
    const ext = fileName.split(".").pop()?.toLowerCase();
    if (!MIME[mime].includes(ext)) fail("ATTACHMENT_REJECTED", "extension/mime mismatch", 422);
    let scanStatus = "unverified_no_port";
    if (options.fileScanner) {
      const r = await options.fileScanner({ tenantId: p.tenantId, fileRef: input.fileRef, mimeType: mime, sizeBytes: input.sizeBytes });
      if (r?.status === "infected") fail("ATTACHMENT_REJECTED", "scanner", 422);
      scanStatus = r?.status === "clean" ? "verified_clean" : "unverified_no_port";
    }
    const a = { id: idFactory(), fileRef: input.fileRef, fileName, mimeType: mime, sizeBytes: input.sizeBytes, scanStatus, addedBy: actorId };
    p.attachments.push(a); p.version += 1; log(p, "attachment_added", actorId);
    return { ...a, downloadAllowed: scanStatus === "verified_clean" };
  }

  async function shareProject(input = {}) {
    const { p, tenantId, actorId } = access(input, "owner"); rejectForbidden(input); requireEnabled();
    if (p.deleted || p.ownerClosed) fail("INVALID_STATE", "cannot share", 409);
    if (input.explicitShare !== true) fail("EXPLICIT_SHARE_REQUIRED", "explicit", 422);
    if (!isStr(input.recipientId, 128) || input.recipientId === actorId) fail("VALIDATION", "recipient");
    if (!["view", "edit"].includes(input.permission)) fail("VALIDATION", "permission");
    // No fake collaborators: a named share needs a verified recipient.
    if (!options.userDirectory) fail("DIRECTORY_UNAVAILABLE", "no directory", 503);
    const found = await options.userDirectory({ tenantId, userId: input.recipientId });
    const ok = found === true || (found?.exists === true && (found.tenantId === undefined || found.tenantId === tenantId));
    if (!ok) fail("RECIPIENT_NOT_FOUND", "recipient", 404);
    bump("share", tenantId, actorId, limits.sharesPerActor);
    const existing = p.shares.find((s) => s.userId === input.recipientId);
    if (!existing && p.shares.filter((s) => s.active).length >= limits.sharesPerProject) fail("RATE_LIMITED", "share cap", 429);
    if (existing) { existing.permission = input.permission; existing.active = true; }
    else p.shares.push({ userId: input.recipientId, permission: input.permission, active: true });
    p.version += 1; log(p, "shared", actorId); return view(p, "owner");
  }

  function revokeShare(input = {}) {
    const { tenantId, actorId } = auth(input); const p = find(tenantId, input.projectId);
    const target = input.recipientId ?? actorId;
    if (p.ownerId !== actorId && target !== actorId) fail("NOT_FOUND", "project", 404); // recipient may leave
    const s = p.shares.find((x) => x.userId === target && x.active);
    if (!s) fail("NOT_FOUND", "share", 404);
    s.active = false; p.version += 1; log(p, "share_revoked", actorId);
    return { revoked: true, visibility: view(p, "owner").visibility };
  }

  function createLink(input = {}) {
    const { p, actorId } = access(input, "owner"); rejectForbidden(input); requireEnabled();
    if (p.deleted || p.ownerClosed) fail("INVALID_STATE", "cannot link", 409);
    if (input.explicitShare !== true) fail("EXPLICIT_SHARE_REQUIRED", "explicit", 422);
    const token = tokenFactory(); p.linkHash = hash(token); p.version += 1; log(p, "link_created", actorId);
    return { token, visibility: "link_limited", permission: "view" }; // shown once; only hash stored
  }
  function revokeLink(input = {}) {
    const { p, actorId } = access(input, "owner");
    if (!p.linkHash) fail("NOT_FOUND", "link", 404);
    p.linkHash = null; p.version += 1; log(p, "link_revoked", actorId);
    return { revoked: true, visibility: view(p, "owner").visibility };
  }
  function accessByLink(input = {}) {
    if (!isStr(input.tenantId, 128) || !isStr(input.token, 512)) fail("LINK_INVALID", "link", 404);
    const digest = Buffer.from(hash(input.token));
    const p = [...projects.values()].find((x) => x.tenantId === input.tenantId && x.linkHash && !x.deleted && !x.purged
      && timingSafeEqual(Buffer.from(x.linkHash), digest));
    if (!p) fail("LINK_INVALID", "link", 404);
    return view(p, "link_viewer");
  }

  function deleteProject(input = {}) {
    const { p, actorId } = access(input, "owner");
    if (input.confirm !== true) fail("CONFIRM_REQUIRED", "confirm", 422);
    if (p.deleted) fail("INVALID_STATE", "already deleted", 409);
    p.deleted = true; p.linkHash = null; for (const s of p.shares) s.active = false;
    p.version += 1; log(p, "deleted", actorId); return { deleted: true, restorable: true };
  }
  function restoreProject(input = {}) {
    const { p, actorId } = access(input, "owner");
    if (!p.deleted) fail("INVALID_STATE", "not deleted", 409);
    p.deleted = false; p.version += 1; log(p, "restored", actorId);
    return view(p, "owner"); // old shares/link are NOT restored
  }
  function purgeProject(input = {}) {
    const { p, actorId } = access(input, "owner");
    if (input.confirm !== true) fail("CONFIRM_REQUIRED", "confirm", 422);
    if (!p.deleted) fail("INVALID_STATE", "delete first", 409);
    Object.assign(p, { titleBn: null, titleEn: null, goalBn: null, goalEn: null, noteBn: null, noteEn: null,
      tasks: [], attachments: [], shares: [], linkHash: null, purged: true });
    log(p, "purged", actorId); return { purged: true };
  }

  function exportProject(input = {}) {
    const { p, actorId } = access(input, "owner");
    log(p, "exported", actorId);
    const v = view(p, "owner");
    return { format: "personal-project-export-v1", project: v,
      history: audit.filter((a) => a.tenantId === p.tenantId && a.projectId === p.id).map(({ seq: s, action, actorId: a, messageBn, messageEn }) => ({ seq: s, action, actorId: a, messageBn, messageEn })) };
  }
  function listAudit(input = {}) {
    const { p } = access(input, "owner");
    return audit.filter((a) => a.tenantId === p.tenantId && a.projectId === p.id)
      .map(({ seq: s, action, actorId, messageBn, messageEn }) => ({ seq: s, action, actorId, messageBn, messageEn }));
  }

  // Host-only lifecycle hooks (not routed): closing the owner account
  // revokes every share/link and archives live work; reopening restores
  // none of the old sharing. Host retention policy owns final erasure.
  function handleOwnerAccountClosed(input = {}) {
    if (!isStr(input.tenantId, 128) || !isStr(input.ownerId, 128)) fail("VALIDATION", "owner");
    let affected = 0;
    for (const p of projects.values()) {
      if (p.tenantId !== input.tenantId || p.ownerId !== input.ownerId || p.purged) continue;
      p.ownerClosed = true; p.linkHash = null; for (const s of p.shares) s.active = false;
      if (!p.deleted && (p.status === "active" || p.status === "paused")) p.status = "archived";
      p.version += 1; log(p, "owner_closed", input.ownerId); affected += 1;
    }
    return { affected };
  }
  function handleOwnerAccountReopened(input = {}) {
    if (!isStr(input.tenantId, 128) || !isStr(input.ownerId, 128)) fail("VALIDATION", "owner");
    let affected = 0;
    for (const p of projects.values()) {
      if (p.tenantId !== input.tenantId || p.ownerId !== input.ownerId || p.purged) continue;
      p.ownerClosed = false; p.version += 1; log(p, "owner_reopened", input.ownerId); affected += 1;
    }
    return { affected };
  }

  return { createProject, listProjects, getProject, updateProject, addTask, updateTask,
    addAttachment, shareProject, revokeShare, createLink, revokeLink, accessByLink,
    deleteProject, restoreProject, purgeProject, exportProject, listAudit,
    handleOwnerAccountClosed, handleOwnerAccountReopened,
    setEnabled(v) { enabled = v !== false; }, isEnabled: () => enabled };
}
