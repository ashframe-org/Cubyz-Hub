# Reset a password

List users:

```bash
docker compose exec addons node scripts/reset-password.js --list
```

Temporary password (printed once, clears that user's sessions):

```bash
docker compose exec addons node scripts/reset-password.js <username>
```

Specific password:

```bash
docker compose exec addons node scripts/reset-password.js <username> 'new-password'
```

Keep sessions:

```bash
docker compose exec addons node scripts/reset-password.js <username> --no-sessions
```

If `SQLITE_READONLY`:

```bash
docker compose exec --user "$(id -u):$(id -g)" addons \
  node scripts/reset-password.js <username>
```

Or fix ownership:

```bash
sudo chown -R "$(id -u):$(id -g)" runtime
```

## Manual

```bash
docker compose exec addons node -e '
const bcrypt = require("bcrypt");
const Database = require("better-sqlite3");
const db = new Database(process.env.DB_PATH || "runtime/cubyzhub.db");
const hash = bcrypt.hashSync(process.argv[1], 12);
const r = db.prepare("UPDATE users SET password = ? WHERE username = ?").run(hash, process.argv[2]);
console.log("updated rows:", r.changes);
' 'new-password' 'username'
```

The manual command does not clear existing sessions.
