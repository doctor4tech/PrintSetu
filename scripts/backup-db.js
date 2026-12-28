import { resolve } from "node:path";
import { openDatabase, createVerifiedBackup } from "@printsetu/database";

const dataDir = resolve(process.env.PRINTSETU_DATA_DIR || "./data");
const backupDir = resolve(process.env.PRINTSETU_BACKUP_DIR || `${dataDir}/backups`);
const db = openDatabase(`${dataDir}/printsetu.sqlite`);
const res = createVerifiedBackup(db, backupDir, { note: "CLI backup" });
db.close();
console.log(JSON.stringify(res, null, 2));
if (!res.integrity.ok) process.exit(1);
