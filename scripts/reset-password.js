#!/usr/bin/env node
/**
 * Reset a Cubyz Hub user's password without publishing or restoring any
 * existing hash.
 *
 * Usage:
 *   node scripts/reset-password.js --list
 *   node scripts/reset-password.js <username>
 *   node scripts/reset-password.js <username> <new-password>
 *   node scripts/reset-password.js <username> --no-sessions
 *   node scripts/reset-password.js --db /path/to/cubyzhub.db <username>
 *
 * Environment:
 *   DB_PATH            default: runtime/cubyzhub.db
 *   SESSIONS_DB_PATH   default: data/sessions.sqlite
 *
 * Running inside Docker:
 *   docker compose exec addons node scripts/reset-password.js --list
 *   docker compose exec addons node scripts/reset-password.js iNiKKo
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3";
import bcrypt from "bcrypt";

const DEFAULT_DB = process.env.DB_PATH || path.join(process.cwd(), "runtime", "cubyzhub.db");
const DEFAULT_SESSIONS =
  process.env.SESSIONS_DB_PATH || path.join(process.cwd(), "data", "sessions.sqlite");

// Let `... --list | head` exit quietly instead of printing EPIPE noise.
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

function usage() {
  console.log(`Reset a Cubyz Hub password.

Usage:
  node scripts/reset-password.js --list
  node scripts/reset-password.js [--] <username>
  node scripts/reset-password.js [--] <username> <new-password>
  node scripts/reset-password.js <username> --no-sessions
  node scripts/reset-password.js --db <path> <username>

Usernames beginning with "-" also work; use "--" before the username if a
username is ever mistaken for an option.

Options:
  --list             list usernames, do not change anything
  --no-sessions      keep the user's current sessions signed in
  --db <path>        database path (default: ${DEFAULT_DB})
  --sessions-db <path> session database path (default: ${DEFAULT_SESSIONS})

With no password argument a strong temporary password is generated and
printed once. Give it to the user privately and ask them to change it.
`);
}

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

const args = process.argv.slice(2);
let list = false;
let noSessions = false;
let dbPath = DEFAULT_DB;
let sessionsPath = DEFAULT_SESSIONS;
let endOfOptions = false;
const positional = [];

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (!endOfOptions) {
    if (arg === "--") {
      endOfOptions = true;
      continue;
    }
    if (arg === "--list") {
      list = true;
      continue;
    }
    if (arg === "--no-sessions") {
      noSessions = true;
      continue;
    }
    if (arg === "--db") {
      if (i + 1 >= args.length) fail("--db needs a path");
      dbPath = args[++i];
      continue;
    }
    if (arg === "--sessions-db") {
      if (i + 1 >= args.length) fail("--sessions-db needs a path");
      sessionsPath = args[++i];
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    }
  }
  // Anything else, including usernames that start with "-", is positional.
  positional.push(arg);
}

if (!fs.existsSync(dbPath)) {
  fail(`Database not found: ${dbPath}\nStart the app once or pass --db <path>.`);
}

const db = new Database(dbPath);
db.pragma("busy_timeout = 5000");

if (list) {
  const rows = db.prepare("SELECT id, username FROM users ORDER BY username COLLATE NOCASE").all();
  for (const row of rows) console.log(`${row.id}\t${row.username}`);
  db.close();
  process.exit(0);
}

const username = positional[0];
if (!username) {
  db.close();
  usage();
  process.exit(1);
}

const user = db.prepare("SELECT id, username FROM users WHERE username = ?").get(username);
if (!user) {
  db.close();
  fail(`No user named "${username}". Run with --list to see usernames.`);
}

let password = positional[1];
let generated = false;
if (password === undefined) {
  password = crypto.randomBytes(18).toString("base64url");
  generated = true;
} else {
  if (password.length < 8 || password.length > 200) {
    db.close();
    fail("Password must be between 8 and 200 characters.");
  }
}

const hash = bcrypt.hashSync(password, 12);
let result;
try {
  result = db
    .prepare("UPDATE users SET password = ? WHERE id = ?")
    .run(hash, user.id);
} catch (error) {
  if (error.code === "SQLITE_READONLY") {
    db.close();
    fail(
      "Database is not writable by this user. Run the reset as the same user " +
        "that runs the app, or fix ownership of runtime/cubyzhub.db."
    );
  }
  db.close();
  throw error;
}

if (result.changes !== 1) {
  db.close();
  fail("Password update failed.");
}

let clearedSessions = 0;
if (!noSessions && fs.existsSync(sessionsPath)) {
  try {
    const sessionsDb = new Database(sessionsPath);
    sessionsDb.pragma("busy_timeout = 5000");
    const rows = sessionsDb.prepare("SELECT sid, sess FROM sessions").all();
    const remove = sessionsDb.prepare("DELETE FROM sessions WHERE sid = ?");
    const clear = sessionsDb.transaction(() => {
      for (const row of rows) {
        try {
          const data = JSON.parse(row.sess);
          if (data?.user && String(data.user.id) === String(user.id)) {
            remove.run(row.sid);
            clearedSessions += 1;
          }
        } catch {
          // Ignore malformed or non-JSON session rows.
        }
      }
    });
    clear();
    sessionsDb.close();
  } catch (error) {
    console.warn(`Could not clear sessions (${sessionsPath}): ${error.message}`);
  }
}

db.close();

console.log(`Password reset for ${user.username} (id ${user.id}).`);
if (generated) console.log(`Temporary password: ${password}`);
console.log("Give it to the user privately. They should change it after logging in.");
if (!noSessions) console.log(`Cleared ${clearedSessions} active session(s).`);
