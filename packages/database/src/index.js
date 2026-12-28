import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PRICING_CONFIG } from "@printsetu/pricing-engine";

const __dirname = dirname(fileURLToPath(import.meta.url));
function resolveDefaultMigrationsDir() {
  if (process.env.PRINTSETU_MIGRATIONS_DIR && existsSync(process.env.PRINTSETU_MIGRATIONS_DIR)) {
    return resolve(process.env.PRINTSETU_MIGRATIONS_DIR);
  }
  const candidates = [
    resolve(__dirname, "../../../database/migrations"),    // workspace: packages/database/src
    resolve(__dirname, "../../../../database/migrations"), // bundled: node_modules/@printsetu/database/src
  ];
  return candidates.find((p) => existsSync(p)) || candidates[0];
}
export const DEFAULT_MIGRATIONS_DIR = resolveDefaultMigrationsDir();

export function openDatabase(dbPath, { migrationsDir = DEFAULT_MIGRATIONS_DIR } = {}) {
  if (dbPath !== ":memory:") {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA busy_timeout = 5000;");
  runMigrations(db, migrationsDir);
  return db;
}

export function runMigrations(db, migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);`);
  const applied = new Set(db.prepare("SELECT version FROM schema_migrations").all().map((r) => r.version));
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const appliedNow = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    db.exec("BEGIN IMMEDIATE;");
    try {
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(file, new Date().toISOString());
      db.exec("COMMIT;");
      appliedNow.push(file);
    } catch (err) {
      db.exec("ROLLBACK;");
      throw new Error(`Migration ${file} failed: ${err.message}`);
    }
  }
  return appliedNow;
}

export function withTransaction(db, fn) {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = fn();
    db.exec("COMMIT;");
    return result;
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
}

export function computeAuditHash({ prevHash, id, businessId, branchId, actorUserId, action, targetType, targetId, oldValueJson, newValueJson, reason, createdAt }) {
  const payload = JSON.stringify([
    prevHash,
    id,
    businessId || null,
    branchId || null,
    actorUserId || null,
    action,
    targetType || null,
    targetId || null,
    oldValueJson || null,
    newValueJson || null,
    reason || null,
    createdAt,
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

export function appendAuditLog(db, {
  businessId = null,
  branchId = null,
  actorUserId = null,
  action,
  targetType = null,
  targetId = null,
  oldValue = null,
  newValue = null,
  reason = null,
}) {
  const prevRow = db.prepare("SELECT entry_hash FROM audit_logs ORDER BY seq DESC LIMIT 1").get();
  const prevHash = prevRow ? prevRow.entry_hash : "GENESIS";
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  const oldValueJson = oldValue !== null && oldValue !== undefined ? JSON.stringify(oldValue) : null;
  const newValueJson = newValue !== null && newValue !== undefined ? JSON.stringify(newValue) : null;
  const entryHash = computeAuditHash({
    prevHash,
    id,
    businessId,
    branchId,
    actorUserId,
    action,
    targetType,
    targetId,
    oldValueJson,
    newValueJson,
    reason,
    createdAt,
  });

  db.prepare(
    `INSERT INTO audit_logs (
       id, business_id, branch_id, actor_user_id, action, target_type, target_id,
       old_value_json, new_value_json, reason, prev_hash, entry_hash, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    businessId,
    branchId,
    actorUserId,
    action,
    targetType,
    targetId,
    oldValueJson,
    newValueJson,
    reason,
    prevHash,
    entryHash,
    createdAt,
  );

  return { id, prevHash, entryHash, createdAt };
}

export function verifyAuditChain(db) {
  const rows = db.prepare("SELECT * FROM audit_logs ORDER BY seq ASC").all();
  let expectedPrev = "GENESIS";
  for (const row of rows) {
    if (row.prev_hash !== expectedPrev) {
      return { valid: false, brokenAtSeq: row.seq, reason: "prev_hash chain mismatch", totalChecked: rows.length };
    }
    const recomputed = computeAuditHash({
      prevHash: row.prev_hash,
      id: row.id,
      businessId: row.business_id,
      branchId: row.branch_id,
      actorUserId: row.actor_user_id,
      action: row.action,
      targetType: row.target_type,
      targetId: row.target_id,
      oldValueJson: row.old_value_json,
      newValueJson: row.new_value_json,
      reason: row.reason,
      createdAt: row.created_at,
    });
    if (row.entry_hash !== recomputed) {
      return { valid: false, brokenAtSeq: row.seq, reason: "entry_hash tamper detected", totalChecked: rows.length };
    }
    expectedPrev = row.entry_hash;
  }
  return { valid: true, brokenAtSeq: null, reason: null, totalChecked: rows.length };
}

export function sha256File(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

export function checkDatabaseIntegrity(db) {
  const row = db.prepare("PRAGMA integrity_check").get();
  const status = row ? Object.values(row)[0] : "unknown";
  return { ok: status === "ok", status };
}

export function createVerifiedBackup(db, backupDir, { actorUserId = null, note = "Manual backup" } = {}) {
  mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupFile = join(backupDir, `printsetu-backup-${stamp}.sqlite`);
  const escaped = backupFile.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}';`);

  const checkDb = new DatabaseSync(backupFile);
  const integrity = checkDatabaseIntegrity(checkDb);
  checkDb.close();

  const sha256 = sha256File(backupFile);
  const manifestPath = `${backupFile}.manifest.json`;
  const manifest = {
    created_at: new Date().toISOString(),
    file: backupFile,
    sha256,
    integrity_ok: integrity.ok,
    note,
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  db.prepare(
    `INSERT INTO backup_logs (id, operation, backup_path, sha256_hash, integrity_ok, actor_user_id, note, created_at)
     VALUES (?, 'BACKUP', ?, ?, ?, ?, ?, ?)`,
  ).run(randomUUID(), backupFile, sha256, integrity.ok ? 1 : 0, actorUserId, note, new Date().toISOString());

  return { backupFile, manifestPath, sha256, integrity };
}

export function restoreVerifiedBackup(backupFile, targetDbPath) {
  if (!existsSync(backupFile)) throw new Error("Backup file does not exist.");
  const manifestPath = `${backupFile}.manifest.json`;
  if (existsSync(manifestPath)) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const actualHash = sha256File(backupFile);
    if (manifest.sha256 && actualHash !== manifest.sha256) {
      throw new Error("Backup checksum verification failed.");
    }
  }
  const verifyDb = new DatabaseSync(backupFile);
  const integrity = checkDatabaseIntegrity(verifyDb);
  verifyDb.close();
  if (!integrity.ok) {
    throw new Error(`Backup integrity check failed: ${integrity.status}`);
  }
  mkdirSync(dirname(targetDbPath), { recursive: true });
  copyFileSync(backupFile, targetDbPath);
  return { restored: true, targetDbPath, integrity };
}

export function seedDefaultExtraServices(db, businessId, branchId) {
  const defaults = [
    { service_key: "LAMINATION", label: "Lamination", price_paise: 2000, price_unit: "PAGE", sort_order: 1 },
    { service_key: "SPIRAL_BINDING", label: "Spiral Binding", price_paise: 4000, price_unit: "COPY", sort_order: 2 },
    { service_key: "STAPLING", label: "Stapling", price_paise: 500, price_unit: "COPY", sort_order: 3 },
  ];
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO extra_services (id, business_id, branch_id, service_key, label, price_paise, price_unit, enabled, sort_order, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
  );
  const now = new Date().toISOString();
  for (const s of defaults) {
    stmt.run(randomUUID(), businessId, branchId, s.service_key, s.label, s.price_paise, s.price_unit, s.sort_order, now);
  }
}

export function getDefaultBranchPricingJson() {
  return JSON.stringify(DEFAULT_PRICING_CONFIG);
}
