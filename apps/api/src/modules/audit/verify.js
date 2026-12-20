import { entryHash, genesisHash, HASH_RE } from "./hash.js";

/**
 * Tamper detection by recomputation. Pure function over an entry list, so
 * it works identically on the live store, a restored backup, and an
 * exported file handed to an external auditor.
 *
 * Detects: modified fields (hash mismatch), deleted middle entries (seq
 * gap + broken prevHash), inserted/forked entries (prevHash/seq), and
 * reordering. Truncation of the tail is only detectable against an
 * externally anchored expectation — pass `expectedHeadHash` and/or
 * `expectedCount` (from head() checkpointed elsewhere); without them a
 * shortened-but-consistent chain verifies, and the result says so via
 * `truncationChecked: false` rather than pretending otherwise.
 *
 * `anchor` is the retention anchor ({ throughSeq, throughHash }) when the
 * oldest entries were purged; verification then starts from that link.
 */
export function verifyChain(entries, { tenantId, anchor = null, expectedHeadHash = null, expectedCount = null, chainKey = null } = {}) {
  const errors = [];
  let prevHash = anchor?.throughHash ?? genesisHash(tenantId);
  let expectedSeq = (anchor?.throughSeq ?? 0) + 1;
  const seenSeq = new Set();

  for (const e of entries) {
    if (!e || typeof e !== "object") { errors.push({ seq: null, code: "MALFORMED", message: "entry is not an object" }); continue; }
    if (e.tenantId !== tenantId)
      errors.push({ seq: e.seq ?? null, code: "TENANT_MISMATCH", message: `entry tenant ${e.tenantId} != ${tenantId}` });
    if (seenSeq.has(e.seq)) errors.push({ seq: e.seq, code: "DUPLICATE_SEQ", message: `duplicate seq ${e.seq}` });
    seenSeq.add(e.seq);
    if (e.seq !== expectedSeq)
      errors.push({ seq: e.seq ?? null, code: "SEQ_GAP", message: `expected seq ${expectedSeq}, found ${e.seq}` });
    if (e.prevHash !== prevHash)
      errors.push({ seq: e.seq ?? null, code: "PREV_HASH_MISMATCH", message: `seq ${e.seq} prevHash does not match previous entry hash` });
    if (typeof e.hash !== "string" || !HASH_RE.test(e.hash))
      errors.push({ seq: e.seq ?? null, code: "MALFORMED_HASH", message: `seq ${e.seq} hash is not sha256 hex` });
    else if (e.version >= 2 && !chainKey)
      errors.push({ seq: e.seq, code: "CHAIN_KEY_REQUIRED", message: `seq ${e.seq} is a keyed (v2) entry; verification requires the chain key` });
    else if (entryHash(e, e.version >= 2 ? chainKey : null) !== e.hash)
      errors.push({ seq: e.seq, code: "HASH_MISMATCH", message: `seq ${e.seq} content does not match its hash (modified after append)` });
    // Advance along the *stored* links so one tampered entry reports its
    // own errors without cascading false errors onto every later entry.
    if (typeof e.seq === "number") expectedSeq = e.seq + 1;
    if (typeof e.hash === "string") prevHash = e.hash;
  }

  const headSeq = entries.at(-1)?.seq ?? anchor?.throughSeq ?? 0;
  const headHash = entries.at(-1)?.hash ?? anchor?.throughHash ?? genesisHash(tenantId);
  if (expectedCount !== null && entries.length !== expectedCount)
    errors.push({ seq: null, code: "COUNT_MISMATCH", message: `expected ${expectedCount} entries, found ${entries.length}` });
  if (expectedHeadHash !== null && headHash !== expectedHeadHash)
    errors.push({ seq: headSeq, code: "HEAD_MISMATCH", message: "head hash does not match the externally anchored checkpoint (possible truncation or rewrite)" });

  return {
    valid: errors.length === 0,
    tenantId,
    checked: entries.length,
    headSeq, headHash,
    anchor: anchor ? { ...anchor } : null,
    truncationChecked: expectedHeadHash !== null || expectedCount !== null,
    // Honest strength label: keyed entries were verified against the
    // host key; unkeyed-only chains prove consistency, not origin.
    keyed: entries.some((e) => e?.version >= 2),
    errors,
  };
}
