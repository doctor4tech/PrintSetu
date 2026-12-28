import { resolve } from "node:path";
import { openDatabase, checkDatabaseIntegrity } from "@printsetu/database";

const dataDir = resolve(process.env.PRINTSETU_DATA_DIR || "./data");
const dbPath = `${dataDir}/printsetu.sqlite`;
const db = openDatabase(dbPath);
const integrity = checkDatabaseIntegrity(db);
db.close();
console.log(JSON.stringify({ ok: integrity.ok, dbPath, integrity }));
if (!integrity.ok) process.exit(1);
