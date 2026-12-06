// Seeds the forum with starter content so a fresh install doesn't look dead.
// Idempotent: each thread is only inserted if a thread with that exact title
// doesn't already exist.
//
// Run inside the app container (cwd must be the app root):
//   docker compose run --rm --no-deps --entrypoint node addons scripts/seed-forum.js
import { initDb, db } from "../db/index.js";
import { indexThread } from "../services/forumSearch.js";

const ADMIN = process.env.FORUM_ADMIN || "iNiKKo";

const THREADS = [
  {
    title: "Start here: Forum guidelines",
    category: "General",
    type: "guide",
    pinned: 1,
    tags: ["guidelines"],
    body: `Welcome to the CubyzHub forum. A few ground rules keep this a good place to get help and share work.

**Be kind and patient.** People answer in their spare time. No harassment, slurs or personal attacks.

**Search before posting.** Check for an existing thread first — if a GitHub issue already covers it, link that instead of starting a duplicate.

**Pick the right category and type.** Game help and bugs go in **Game**; addon issues in **Addons & Mods**; things you made in **Creation**.

**When reporting a bug, include:**
- Cubyz version and your operating system
- what you did, what you expected, and what happened
- a log, screenshot or crash report if you have one
\`\`\`
Paste long logs in a code block like this.
\`\`\`

**No piracy, spam or off-topic advertising.**

That's it — ask away.`,
  },
  {
    title: "Welcome to the CubyzHub Forum",
    category: "General",
    type: "discussion",
    tags: ["welcome"],
    body: `This is the community forum for everything Cubyz — game help, addons, models, servers and development.

- Stuck in-game? Ask in **Game**.
- Built something? Show it off in **Creation**.
- Working on an addon? **Addons & Mods** and **Development** are yours.

Start a discussion with the button at the top right, and remember to use tags so others can find it later.`,
  },
  {
    title: "Introduce yourself",
    category: "General",
    type: "discussion",
    tags: ["community"],
    body: `New here? Tell us who you are and what you're into — playing, building addons, modelling, or running a server.

A few prompts if you're not sure where to start: how long have you played Cubyz, and what are you working on right now?`,
  },
];

async function main() {
  await initDb();

  const admin = await db.get("SELECT id, username FROM users WHERE username = ?", [ADMIN]);
  let authorId = admin ? admin.id : null;
  if (!authorId) {
    const anyUser = await db.get("SELECT id, username FROM users ORDER BY id ASC LIMIT 1");
    if (!anyUser) {
      console.error(`seed-forum: no users found; create an account first.`);
      await db.close();
      process.exit(1);
    }
    authorId = anyUser.id;
    console.log(`seed-forum: admin "${ADMIN}" not found, using "${anyUser.username}" as author.`);
  }

  let inserted = 0;
  for (const t of THREADS) {
    const existing = await db.get("SELECT id FROM forum_threads WHERE title = ?", [t.title]);
    if (existing) {
      console.log(`skip (exists): ${t.title}`);
      continue;
    }
    await db.run(
      `INSERT INTO forum_threads (author_id, category, title, body, tags, type, pinned, last_activity_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [authorId, t.category, t.title, t.body, JSON.stringify(t.tags), t.type, t.pinned || 0]
    );
    const row = await db.get("SELECT id FROM forum_threads WHERE title = ?", [t.title]);
    if (row) {
      if (t.pinned) await db.run("UPDATE forum_threads SET pinned_at = CURRENT_TIMESTAMP WHERE id = ?", [row.id]);
      await indexThread(row.id);
    }
    inserted++;
    console.log(`inserted: ${t.title}`);
  }

  console.log(`seed-forum: done, ${inserted} thread(s) inserted.`);
  await db.close();
}

main().catch((err) => {
  console.error("seed-forum failed:", err);
  process.exit(1);
});
