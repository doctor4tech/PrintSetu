import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const SCAN_DIRS = ["apps", "packages", "services", "database", "supabase", "installers", ".github"];
const FORBIDDEN_PATTERNS = [
  /ashiana/i,
  /oalfzgluqroqbbrulhpr/i,
  /erskgaur2008/i,
  /sb_publishable_PND9f9FKbNrxlEakSgLKYA/i,
  /AshianaNative/i,
  /role_portal_module_permissions/i,
];

const violations = [];

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".git" || entry === "vendor") continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full);
    else if (/\.(js|mjs|cjs|ts|json|html|css|sql|yml|yaml|iss|ps1|bat|vbs|webmanifest)$/.test(entry)) {
      const text = readFileSync(full, "utf8");
      for (const re of FORBIDDEN_PATTERNS) {
        if (re.test(text)) {
          violations.push(`${relative(ROOT, full)} matched forbidden pattern ${re}`);
        }
      }
    }
  }
}

for (const d of SCAN_DIRS) {
  try { walk(join(ROOT, d)); } catch { /* skip missing dir */ }
}

if (violations.length) {
  console.error("DECOUPLING CHECK FAILED:");
  for (const v of violations) console.error("  -", v);
  process.exit(1);
}
console.log("PASS: Zero Ashiana Attendance coupling found in PrintSetu runtime/config/CI files.");
