import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  openDatabase,
  appendAuditLog,
  verifyAuditChain,
  createVerifiedBackup,
  restoreVerifiedBackup,
  checkDatabaseIntegrity,
} from "@printsetu/database";

test("SQLite migrations, tamper-evident audit chain, backup and restore roundtrip", () => {
  const dir = mkdtempSync(join(tmpdir(), "ps-db-test-"));
  try {
    const dbPath = join(dir, "main.sqlite");
    const backupDir = join(dir, "backups");
    const restoredPath = join(dir, "restored.sqlite");

    const db = openDatabase(dbPath);
    assert.equal(checkDatabaseIntegrity(db).ok, true);

    appendAuditLog(db, { action: "EVENT_1", newValue: { a: 1 } });
    appendAuditLog(db, { action: "EVENT_2", newValue: { b: 2 } });
    appendAuditLog(db, { action: "EVENT_3", newValue: { c: 3 } });

    const validBefore = verifyAuditChain(db);
    assert.equal(validBefore.valid, true);
    assert.equal(validBefore.totalChecked, 3);

    // Backup & verified restore
    const backup = createVerifiedBackup(db, backupDir, { note: "test backup" });
    assert.equal(backup.integrity.ok, true);
    const restored = restoreVerifiedBackup(backup.backupFile, restoredPath);
    assert.equal(restored.restored, true);

    const restoredDb = openDatabase(restoredPath);
    assert.equal(verifyAuditChain(restoredDb).valid, true);
    restoredDb.close();

    // Tamper with row 2 and confirm chain verifier catches it immediately
    db.prepare("UPDATE audit_logs SET new_value_json = '{\"b\":999}' WHERE seq = 2").run();
    const afterTamper = verifyAuditChain(db);
    assert.equal(afterTamper.valid, false);
    assert.equal(afterTamper.brokenAtSeq, 2);

    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
