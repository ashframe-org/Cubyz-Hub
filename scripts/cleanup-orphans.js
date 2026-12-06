import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import sqlite3 from "sqlite3";
import { open } from "sqlite";

// Reports (and optionally deletes) files on disk that no DB row references
// anymore, plus DB references that point at missing files.
//
// Why this exists: every delete route removes the DB row BEFORE unlinking
// files (see deleteAddonCascade in server.js), so a crash mid-cleanup leaves
// orphan files (wasted disk, harmless) rather than dangling references
// (broken downloads/images). Orphans accumulate silently without this.
//
// Usage:
//   node scripts/cleanup-orphans.js            # dry run, report only
//   node scripts/cleanup-orphans.js --delete   # move orphans to a trash dir
//
// --delete NEVER unlinks: files are moved to .trash-<timestamp>/ (same
// layout, next to the data dirs) so a verification pass can confirm nothing
// broke before the trash is emptied with rm -rf. Each file is also
// re-checked against the DB immediately before moving it, so anything
// uploaded between the scan and the move is skipped, not trashed.
// Read-only towards the DB in both modes — rows are never touched.
// DB path override: DB_PATH env var.
const DRY_RUN = !process.argv.includes("--delete");

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");
// Which layout holds the LIVE data? In a compose checkout it's runtime/
// (./cubyzhub.db doesn't exist at root); inside the app container it's the
// bare layout (/app/cubyzhub.db is the live bind-mount, while /app/runtime/
// is only a stale build-time copy — see .dockerignore — so the bare layout
// must win whenever its DB file exists).
const bareDb = path.join(repoRoot, "cubyzhub.db");
const runtimeDir = path.join(repoRoot, "runtime");
const useBare = fs.existsSync(bareDb);
const DB_PATH = process.env.DB_PATH || (useBare ? bareDb : path.join(runtimeDir, "cubyzhub.db"));
const liveRoot = useBare ? repoRoot : runtimeDir;
const dataDirs = ["uploads", "avatars", "banners"]
  .map((d) => path.join(liveRoot, d))
  .filter((d) => fs.existsSync(d));

function normalizeRef(url) {
  if (!url || typeof url !== "string") return null;
  const clean = url.split("?")[0].replace(/^\/+/, "");
  // Only local stored files count — external release/http links are not ours.
  if (!/^(uploads|avatars|banners)\//.test(clean)) return null;
  return clean;
}

function parseJsonArray(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function walk(dir, base, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) out.push(path.relative(base, full).replace(/\\/g, "/"));
  }
  return out;
}

const db = await open({ filename: DB_PATH, driver: sqlite3.Database });

const referenced = new Set();
const addCols = (rows, cols) => {
  for (const row of rows) for (const col of cols) {
    const n = normalizeRef(row[col]);
    if (n) referenced.add(n);
  }
};

try {
  addCols(await db.all("SELECT fileUrl, iconUrl, bannerUrl, iconThumbUrl, bannerThumbUrl, screenshots FROM addons"), ["fileUrl", "iconUrl", "bannerUrl", "iconThumbUrl", "bannerThumbUrl"]);
  for (const row of await db.all("SELECT screenshots FROM addons WHERE screenshots IS NOT NULL")) {
    for (const s of parseJsonArray(row.screenshots)) {
      const n = normalizeRef(s);
      if (n) referenced.add(n);
    }
  }
  addCols(await db.all("SELECT fileUrl FROM versions"), ["fileUrl"]);
  addCols(await db.all("SELECT glb_path, texture_path, thumbnail_path FROM models"), ["glb_path", "texture_path", "thumbnail_path"]);
  addCols(await db.all("SELECT icon_url FROM servers"), ["icon_url"]);
  addCols(await db.all("SELECT avatarUrl, bannerUrl FROM users"), ["avatarUrl", "bannerUrl"]);
  for (const row of await db.all("SELECT screenshots FROM changelog_entries WHERE screenshots IS NOT NULL")) {
    for (const s of parseJsonArray(row.screenshots)) {
      const n = normalizeRef(s);
      if (n) referenced.add(n);
    }
  }
} catch (err) {
  console.error(`Failed to read references from ${DB_PATH}:`, err.message);
  process.exit(1);
} finally {
  await db.close();
}

// Disk files, keyed in the same space as refs ("uploads/...",
// "avatars/...", "banners/...") regardless of layout.
const onDisk = new Map(); // key -> absolute path
for (const dir of dataDirs) {
  // dir is either <root>/runtime/uploads (compose) or <root>/uploads (bare)
  // — either way the last segment is the ref-space prefix.
  const prefix = path.basename(dir);
  for (const rel of walk(dir, dir, [])) {
    onDisk.set(path.posix.join(prefix, rel.split(path.sep).join("/")), path.join(dir, rel));
  }
}

let orphanBytes = 0;
const orphans = [];
for (const [rel, abs] of onDisk) {
  if (!referenced.has(rel)) {
    const size = fs.statSync(abs).size;
    orphanBytes += size;
    orphans.push({ rel, abs, size });
  }
}
const dangling = [...referenced].filter((rel) => !onDisk.has(rel));

console.log(`DB: ${DB_PATH}`);
console.log(`Referenced files: ${referenced.size}, files on disk: ${onDisk.size}`);
console.log(`Orphan files (on disk, unreferenced): ${orphans.length} (${(orphanBytes / 1024).toFixed(1)} KB)`);
for (const o of orphans.slice(0, 50)) console.log(`  orphan: ${o.rel} (${o.size} bytes)`);
if (orphans.length > 50) console.log(`  ... and ${orphans.length - 50} more`);
console.log(`Dangling references (in DB, missing on disk): ${dangling.length}`);
for (const d of dangling.slice(0, 50)) console.log(`  missing: ${d}`);
if (dangling.length > 50) console.log(`  ... and ${dangling.length - 50} more`);

if (DRY_RUN) {
  console.log("\nDry run — nothing moved. Re-run with --delete to move orphan files to trash.");
} else if (orphans.length) {
  // Re-open the DB for per-file re-verification: a file uploaded after the
  // scan above (but before its move) must be skipped, not trashed.
  const db2 = await open({ filename: DB_PATH, driver: sqlite3.Database });
  const isReferencedNow = async (rel) => {
    const url = "/" + rel;
    const row = await db2.get(
      `SELECT 1 FROM addons WHERE fileUrl = ? OR iconUrl = ? OR bannerUrl = ? OR iconThumbUrl = ? OR bannerThumbUrl = ? OR screenshots LIKE '%' || ? || '%'
       UNION SELECT 1 FROM versions WHERE fileUrl = ?
       UNION SELECT 1 FROM models WHERE glb_path = ? OR texture_path = ? OR thumbnail_path = ?
       UNION SELECT 1 FROM servers WHERE icon_url = ?
       UNION SELECT 1 FROM users WHERE avatarUrl = ? OR bannerUrl = ?
       UNION SELECT 1 FROM changelog_entries WHERE screenshots LIKE '%' || ? || '%' LIMIT 1`,
      [url, url, url, url, url, rel, url, url, url, url, url, url, url, rel]
    );
    return !!row;
  };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const trashDir = path.join(liveRoot, `.trash-${stamp}`);
  let moved = 0, movedBytes = 0, skipped = 0;
  for (const o of orphans) {
    try {
      if (await isReferencedNow(o.rel)) {
        skipped++;
        console.log(`  skip (referenced since scan): ${o.rel}`);
        continue;
      }
      const dest = path.join(trashDir, o.rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try {
        fs.renameSync(o.abs, dest);
      } catch (err) {
        if (err.code !== "EXDEV") throw err;
        // Trash lives on a different mount than the data dirs (e.g. /app
        // overlay vs. bind-mounted /app/uploads inside the container).
        fs.copyFileSync(o.abs, dest);
        fs.unlinkSync(o.abs);
      }
      moved++;
      movedBytes += o.size;
    } catch (err) {
      console.warn(`Failed to move ${o.rel}:`, err.message);
    }
  }
  await db2.close();
  console.log(`\nMoved ${moved} files (${(movedBytes / 1024).toFixed(1)} KB) to ${trashDir}, skipped ${skipped} newly-referenced.`);
  console.log(`Verify the site, then finalize with: rm -rf ${trashDir}`);
  console.log(`To undo (before finalizing): cp -a ${trashDir}/* ${liveRoot}/`);
} else {
  console.log("\nNothing to move.");
}
