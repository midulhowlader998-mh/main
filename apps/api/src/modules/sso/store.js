/**
 * In-memory reference store. Records hold only SHA-256 hashes of codes,
 * tokens and client secrets — plaintext bearer material exists solely in
 * the response that minted it. `snapshot()` is the at-rest view (what a
 * database dump would show) and is what tests grep for leaked plaintext.
 * A production adapter implements the same surface over the SQL migration.
 */
export class SsoStore {
  constructor() {
    this.clients = new Map();       // clientId -> client record (secretHash only)
    this.codesByHash = new Map();   // codeHash -> authorization code record
    this.tokensByHash = new Map();  // tokenHash -> access/refresh token record
    this.consents = new Map();      // `${userId}\0${clientId}` -> consent record
    this.audit = [];
  }

  putClient(client) { this.clients.set(client.clientId, client); return client; }
  getClient(clientId) { return this.clients.get(clientId) ?? null; }
  listClientsByOwner(ownerId) {
    return [...this.clients.values()].filter((c) => c.ownerId === ownerId);
  }

  putCode(code) { this.codesByHash.set(code.codeHash, code); return code; }
  getCodeByHash(hash) { return this.codesByHash.get(hash) ?? null; }
  codesWhere(predicate) { return [...this.codesByHash.values()].filter(predicate); }

  putToken(token) { this.tokensByHash.set(token.tokenHash, token); return token; }
  getTokenByHash(hash) { return this.tokensByHash.get(hash) ?? null; }
  tokensWhere(predicate) { return [...this.tokensByHash.values()].filter(predicate); }

  consentKey(userId, clientId) { return `${userId}\0${clientId}`; }
  putConsent(consent) {
    this.consents.set(this.consentKey(consent.userId, consent.clientId), consent);
    return consent;
  }
  getConsent(userId, clientId) {
    return this.consents.get(this.consentKey(userId, clientId)) ?? null;
  }
  deleteConsent(userId, clientId) {
    return this.consents.delete(this.consentKey(userId, clientId));
  }
  listConsentsByUser(userId) {
    return [...this.consents.values()].filter((c) => c.userId === userId);
  }

  log(event) { this.audit.push(event); return event; }

  counts() {
    return {
      clients: this.clients.size,
      codes: this.codesByHash.size,
      tokens: this.tokensByHash.size,
      consents: this.consents.size,
      auditEvents: this.audit.length,
    };
  }

  /** Deep-cloned at-rest view. Contains hashes only — safe to inspect/log. */
  snapshot() {
    return structuredClone({
      clients: [...this.clients.values()],
      codes: [...this.codesByHash.values()],
      tokens: [...this.tokensByHash.values()],
      consents: [...this.consents.values()],
      audit: this.audit,
    });
  }
}
