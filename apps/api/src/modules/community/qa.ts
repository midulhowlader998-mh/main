// Community Q&A: questions, answers, one accepted answer (asker only),
// votes with no self-voting, and a reputation summary derived from real
// activity — points are computed, never stored as a purchasable balance.

import { fail, optionalText, paginate, requireNonEmpty, type Page } from "./errors.ts";
import {
  assertGroupWritable,
  assertNotBlockedBy,
  assertNotSuspended,
  getGroupForViewer,
  getGroupRaw,
  requireActiveMember,
} from "./groups.ts";
import type { RateLimiter } from "./ratelimit.ts";
import type { Deps } from "./store.ts";
import type { Answer, Question, ReputationSummary, Vote } from "./types.ts";

export function askQuestion(
  deps: Deps, limiter: RateLimiter, authorId: string, groupId: string,
  input: { title: string; body?: string; tags?: string[] },
): Question {
  const group = getGroupRaw(deps, groupId);
  assertGroupWritable(group);
  if (group.kind === "channel") fail("INVALID_STATE", "Q&A lives in groups, not channels", "প্রশ্নোত্তর গ্রুপে হয়, চ্যানেলে নয়");
  assertNotSuspended(deps, authorId);
  requireActiveMember(deps, group, authorId);
  const tags = (input.tags ?? []).map((t) => requireNonEmpty(t, "tag", 40).toLowerCase());
  if (tags.length > 5) fail("VALIDATION", "at most 5 tags", "সর্বোচ্চ ৫টি ট্যাগ");
  if (new Set(tags).size !== tags.length) fail("VALIDATION", "tags must be unique", "ট্যাগগুলো আলাদা হতে হবে");
  limiter.check(deps, authorId, "question");
  const now = deps.now();
  const question: Question = {
    id: deps.newId(), groupId, authorId,
    title: requireNonEmpty(input.title, "title", 200),
    body: optionalText(input.body, "body", 10_000),
    tags, acceptedAnswerId: null, answerCount: 0, score: 0,
    createdAt: now, updatedAt: now, removedAt: null, removedBy: null,
  };
  deps.store.questions.set(question.id, question);
  return question;
}

export function getQuestion(deps: Deps, questionId: string): Question {
  const q = deps.store.questions.get(questionId);
  if (!q) fail("NOT_FOUND", "question not found", "প্রশ্ন পাওয়া যায়নি");
  return q as Question;
}

export function listQuestions(
  deps: Deps, viewerId: string | null, groupId: string,
  query: { tag?: string; unansweredOnly?: boolean; page?: number; pageSize?: number } = {},
): Page<Question> {
  getGroupForViewer(deps, viewerId, groupId);
  let all = [...deps.store.questions.values()].filter((q) => q.groupId === groupId && q.removedAt === null);
  if (query.tag) all = all.filter((q) => q.tags.includes(query.tag as string));
  if (query.unansweredOnly) all = all.filter((q) => q.acceptedAnswerId === null);
  all.sort((a, b) => b.createdAt - a.createdAt);
  return paginate(all, query.page, query.pageSize);
}

export function answerQuestion(
  deps: Deps, limiter: RateLimiter, authorId: string, questionId: string, body: string,
): Answer {
  const question = getQuestion(deps, questionId);
  if (question.removedAt !== null) fail("INVALID_STATE", "cannot answer a removed question", "সরানো প্রশ্নে উত্তর দেওয়া যায় না");
  const group = getGroupRaw(deps, question.groupId);
  assertGroupWritable(group);
  assertNotSuspended(deps, authorId);
  requireActiveMember(deps, group, authorId);
  assertNotBlockedBy(deps, authorId, question.authorId);
  limiter.check(deps, authorId, "answer");
  const now = deps.now();
  const answer: Answer = {
    id: deps.newId(), questionId, groupId: question.groupId, authorId,
    body: requireNonEmpty(body, "body", 10_000),
    score: 0, createdAt: now, updatedAt: now, removedAt: null, removedBy: null,
  };
  deps.store.answers.set(answer.id, answer);
  question.answerCount += 1;
  question.updatedAt = now;
  return answer;
}

export function getAnswer(deps: Deps, answerId: string): Answer {
  const a = deps.store.answers.get(answerId);
  if (!a) fail("NOT_FOUND", "answer not found", "উত্তর পাওয়া যায়নি");
  return a as Answer;
}

export function listAnswers(deps: Deps, viewerId: string | null, questionId: string): Answer[] {
  const question = getQuestion(deps, questionId);
  getGroupForViewer(deps, viewerId, question.groupId);
  return [...deps.store.answers.values()]
    .filter((a) => a.questionId === questionId && a.removedAt === null)
    .sort((a, b) => {
      const aAccepted = a.id === question.acceptedAnswerId ? 1 : 0;
      const bAccepted = b.id === question.acceptedAnswerId ? 1 : 0;
      return bAccepted - aAccepted || b.score - a.score || a.createdAt - b.createdAt;
    });
}

/** Only the asker accepts, and only an answer to their own question. Re-accepting moves the mark. */
export function acceptAnswer(deps: Deps, askerId: string, questionId: string, answerId: string | null): Question {
  const question = getQuestion(deps, questionId);
  if (question.authorId !== askerId) fail("FORBIDDEN", "only the asker can accept an answer", "শুধু প্রশ্নকর্তাই উত্তর গ্রহণ করতে পারবেন");
  if (answerId === null) {
    question.acceptedAnswerId = null;
  } else {
    const answer = getAnswer(deps, answerId);
    if (answer.questionId !== questionId) fail("VALIDATION", "that answer belongs to another question", "এই উত্তর অন্য প্রশ্নের");
    if (answer.removedAt !== null) fail("INVALID_STATE", "a removed answer cannot be accepted", "সরানো উত্তর গ্রহণ করা যায় না");
    if (answer.authorId === askerId) fail("SELF_ACTION", "you cannot accept your own answer", "নিজের উত্তর নিজে গ্রহণ করা যায় না");
    question.acceptedAnswerId = answerId;
  }
  question.updatedAt = deps.now();
  return question;
}

function recountScore(deps: Deps, targetType: "question" | "answer", targetId: string): number {
  let score = 0;
  for (const v of deps.store.votes.values()) {
    if (v.targetType === targetType && v.targetId === targetId) score += v.value;
  }
  return score;
}

/** One vote per user; same value again removes it, opposite value flips it. No self-votes. */
export function vote(
  deps: Deps, userId: string, targetType: "question" | "answer", targetId: string, value: number,
): { vote: Vote | null; score: number } {
  if (value !== 1 && value !== -1) fail("VALIDATION", "vote must be 1 or -1", "ভোট ১ বা -১ হতে হবে");
  const target = targetType === "question" ? getQuestion(deps, targetId) : getAnswer(deps, targetId);
  if (target.removedAt !== null) fail("INVALID_STATE", "cannot vote on removed content", "সরানো লেখায় ভোট দেওয়া যায় না");
  if (target.authorId === userId) fail("SELF_ACTION", "you cannot vote on your own content", "নিজের লেখায় নিজে ভোট দেওয়া যায় না");
  assertNotSuspended(deps, userId);
  requireActiveMember(deps, getGroupRaw(deps, target.groupId), userId);
  const key = `${targetType}:${targetId}:${userId}`;
  const existing = deps.store.votes.get(key);
  let current: Vote | null;
  if (existing && existing.value === value) {
    deps.store.votes.delete(key);
    current = null;
  } else {
    current = { targetType, targetId, userId, value: value as 1 | -1 };
    deps.store.votes.set(key, current);
  }
  target.score = recountScore(deps, targetType, targetId);
  return { vote: current, score: target.score };
}

export function removeQuestion(deps: Deps, actorId: string, questionId: string): Question {
  const q = getQuestion(deps, questionId);
  if (q.removedAt !== null) return q;
  q.removedAt = deps.now();
  q.removedBy = actorId;
  q.acceptedAnswerId = null;
  return q;
}

export function restoreQuestion(deps: Deps, questionId: string): Question {
  const q = getQuestion(deps, questionId);
  q.removedAt = null;
  q.removedBy = null;
  return q;
}

export function removeAnswer(deps: Deps, actorId: string, answerId: string): Answer {
  const a = getAnswer(deps, answerId);
  if (a.removedAt !== null) return a;
  a.removedAt = deps.now();
  a.removedBy = actorId;
  const q = deps.store.questions.get(a.questionId);
  if (q) {
    if (q.answerCount > 0) q.answerCount -= 1;
    if (q.acceptedAnswerId === a.id) q.acceptedAnswerId = null;
  }
  return a;
}

export function restoreAnswer(deps: Deps, answerId: string): Answer {
  const a = getAnswer(deps, answerId);
  a.removedAt = null;
  a.removedBy = null;
  const q = deps.store.questions.get(a.questionId);
  if (q) q.answerCount += 1;
  return a;
}

/**
 * Reputation from evidence: accepted answer +15, upvote received +10,
 * downvote received -2. Computed live; there is no way to buy or grant it.
 */
export function reputationOf(deps: Deps, userId: string): ReputationSummary {
  const questions = [...deps.store.questions.values()].filter((q) => q.authorId === userId && q.removedAt === null);
  const answers = [...deps.store.answers.values()].filter((a) => a.authorId === userId && a.removedAt === null);
  const acceptedAnswers = [...deps.store.questions.values()].filter((q) => {
    if (!q.acceptedAnswerId) return false;
    const a = deps.store.answers.get(q.acceptedAnswerId);
    return a !== undefined && a.authorId === userId && a.removedAt === null;
  }).length;
  let upvotesReceived = 0;
  let downvotesReceived = 0;
  const ownIds = new Set([...questions.map((q) => q.id), ...answers.map((a) => a.id)]);
  for (const v of deps.store.votes.values()) {
    if (!ownIds.has(v.targetId)) continue;
    if (v.value === 1) upvotesReceived += 1;
    else downvotesReceived += 1;
  }
  return {
    userId,
    points: acceptedAnswers * 15 + upvotesReceived * 10 - downvotesReceived * 2,
    acceptedAnswers,
    answersGiven: answers.length,
    questionsAsked: questions.length,
    upvotesReceived,
    downvotesReceived,
  };
}
