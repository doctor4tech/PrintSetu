export function computeBackoffMs(attempts, baseMs = 5000, maxMs = 5 * 60 * 1000) {
  const n = Math.max(0, Number(attempts) || 0);
  return Math.min(maxMs, baseMs * Math.pow(2, n));
}

export function nextRetryIso(attempts, nowMs = Date.now()) {
  return new Date(nowMs + computeBackoffMs(attempts)).toISOString();
}

/**
 * Safe interrupted-job reconciliation on agent startup.
 * Never automatically reprints a job whose physical execution is uncertain.
 */
export function reconcileInterruptedJobs(db, nowIso = new Date().toISOString()) {
  const interrupted = db
    .prepare("SELECT id, order_id, assigned_printer, attempts FROM print_jobs WHERE status = 'PRINTING'")
    .all();

  const updateJob = db.prepare(
    `UPDATE print_jobs
     SET status = 'RECONCILE_REQUIRED',
         last_error = 'Agent restarted while job was printing. Confirm whether pages physically printed before retrying.',
         updated_at = ?
     WHERE id = ?`,
  );
  const updateOrder = db.prepare(
    `UPDATE orders
     SET status = 'PROCESSING',
         updated_at = ?
     WHERE id = ? AND status = 'PRINTING'`,
  );

  for (const row of interrupted) {
    updateJob.run(nowIso, row.id);
    updateOrder.run(nowIso, row.order_id);
  }
  return interrupted;
}

export class CloudSyncWorker {
  constructor({ db, cloudApiUrl = "", deviceToken = "", fetchImpl = globalThis.fetch }) {
    this.db = db;
    this.cloudApiUrl = String(cloudApiUrl || "").replace(/\/$/, "");
    this.deviceToken = String(deviceToken || "");
    this.fetchImpl = fetchImpl;
  }

  isConfigured() {
    return Boolean(this.cloudApiUrl && this.deviceToken);
  }

  async flushPending(limit = 20) {
    if (!this.isConfigured()) {
      return { configured: false, synced: 0, failed: 0, skipped: true };
    }
    const now = new Date().toISOString();
    const pending = this.db
      .prepare(
        `SELECT * FROM sync_queue
         WHERE status IN ('PENDING','RETRY') AND next_attempt_at <= ?
         ORDER BY created_at ASC LIMIT ?`,
      )
      .all(now, limit);

    let synced = 0;
    let failed = 0;

    for (const item of pending) {
      try {
        const res = await this.fetchImpl(`${this.cloudApiUrl}/api/sync`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.deviceToken}`,
            "x-idempotency-key": item.idempotency_key,
          },
          body: JSON.stringify({
            entity_type: item.entity_type,
            entity_id: item.entity_id,
            operation: item.operation,
            payload: JSON.parse(item.payload_json),
            idempotency_key: item.idempotency_key,
          }),
        });
        if (!res.ok) throw new Error(`Cloud sync HTTP ${res.status}`);
        this.db
          .prepare("UPDATE sync_queue SET status = 'SYNCED', synced_at = ?, last_error = NULL, updated_at = ? WHERE id = ?")
          .run(new Date().toISOString(), new Date().toISOString(), item.id);
        synced++;
      } catch (err) {
        const attempts = Number(item.attempts || 0) + 1;
        const status = attempts >= 10 ? "FAILED" : "RETRY";
        this.db
          .prepare(
            "UPDATE sync_queue SET status = ?, attempts = ?, next_attempt_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
          )
          .run(status, attempts, nextRetryIso(attempts), String(err.message || err).slice(0, 300), new Date().toISOString(), item.id);
        failed++;
      }
    }
    return { configured: true, synced, failed, skipped: false };
  }
}
