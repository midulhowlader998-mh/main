/**
 * In-memory reference store. Swap the Maps for the tables in
 * migrations/0001_notifications.sql keeping the same transitions:
 * the SQL carries the same status set and the same honesty constraints
 * (external "sent"/"delivered" rows require a provider_message_id).
 */
export class MemoryStore {
  constructor() {
    this.notifications = new Map();   // id -> notification
    this.deliveries = new Map();      // id -> per-channel delivery
    this.attempts = [];               // append-only attempt log
    this.preferences = new Map();     // `${tenantId}:${userId}` -> prefs
    // SEC-17 scope JSON [tenant, principal, op, key] -> record.
    // Principal: account:<senderId ?? recipient userId> (service.js).
    this.idempotency = new Map();     // scope -> {notificationId, payloadHash}
    this.dedupe = new Map();          // scope -> {notificationId, at}
  }

  deliveriesOf(notificationId) {
    return [...this.deliveries.values()]
      .filter((d) => d.notificationId === notificationId);
  }

  stats() {
    const byStatus = {};
    for (const d of this.deliveries.values())
      byStatus[d.status] = (byStatus[d.status] ?? 0) + 1;
    return {
      notifications: this.notifications.size,
      deliveries: this.deliveries.size,
      attempts: this.attempts.length,
      byStatus,
    };
  }
}
