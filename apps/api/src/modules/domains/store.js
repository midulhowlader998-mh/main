/**
 * In-memory reference store. Slug records are never deleted: a released or
 * banned slug stays as a tombstone so the reuse ban and "gone" resolution
 * survive. Custom-domain records likewise stay after removal.
 * Production wiring replaces this with migrations/0001_domains.sql tables;
 * the service only uses these Maps + arrays.
 */
export class DomainsStore {
  constructor() {
    this.slugs = new Map(); // slug -> record (active | released | banned)
    this.customDomains = new Map(); // id -> record (incl. removed tombstones)
    this.dynamicReserved = new Map(); // name -> {name, addedBy, reason, addedAt}
    this.audit = [];
  }
}
