import fs from "node:fs";
import {
  createScryptPasswordHash,
  formatAdminPasswordHashForDotenv,
} from "../lib/admin-credentials.ts";

async function readPasswordInput() {
  const arg = process.argv[2];
  if (arg && arg !== "--stdin") return arg;
  return fs.readFileSync(0, "utf8").replace(/\r?\n$/, "");
}

const password = await readPasswordInput();
if (!password || password.length < 12) {
  console.error("Usage: node scripts/admin-password-hash.mjs <password-at-least-12-chars>");
  console.error("Or pipe via stdin: ... | node scripts/admin-password-hash.mjs --stdin");
  process.exit(1);
}

const rawHash = createScryptPasswordHash(password);
const dotenvAssignment = formatAdminPasswordHashForDotenv(rawHash);

console.log("# Raw value for Vercel / OS process environment variables (do not escape $):");
console.log(rawHash);
console.log("");
console.log("# Next.js .env.local / dotenv serialization ($ escaped for @next/env dotenv-expand):");
console.log(dotenvAssignment);
