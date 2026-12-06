# Resetting a password

The community snapshot deliberately does **not** contain the original password
hashes. Every account is locked until someone resets its password.

Resetting keeps the username, posts, addons and ownership intact. Only the
password changes.

## List usernames

```bash
docker compose exec addons node scripts/reset-password.js --list
```

## Generate a temporary password

```bash
docker compose exec addons node scripts/reset-password.js <username>
```

This prints a strong temporary password once, updates the account and clears
that user's active sessions. Give the password to the user privately and ask
them to change it after logging in.

## Set a specific password

```bash
docker compose exec addons node scripts/reset-password.js <username> 'new-password'
```

Avoid putting real passwords in shell history. Passing the password as an
argument is convenient for a temporary value, but interactive generation is
safer.

## Keep current sessions signed in

```bash
docker compose exec addons node scripts/reset-password.js <username> --no-sessions
```

## Manual method

If you prefer to work directly with the database, the container has Node,
`bcrypt` and `better-sqlite3`:

```bash
docker compose exec addons node -e '
const bcrypt = require("bcrypt");
const Database = require("better-sqlite3");
const db = new Database(process.env.DB_PATH || "runtime/cubyzhub.db");
const hash = bcrypt.hashSync(process.argv[1], 12);
const result = db.prepare("UPDATE users SET password = ? WHERE username = ?").run(hash, process.argv[2]);
console.log("updated rows:", result.changes);
' 'new-password' 'username'
```

The script also clears that user's sessions. The manual command does not, so
the user may stay logged in on old devices until the session expires.

## Admin account

The changelog admin is controlled by `ADMIN_USERNAME` in `.env`, not by a
database flag. Either reset the password of an existing account and set
`ADMIN_USERNAME` to that username, or register a new account, set
`ADMIN_USERNAME` to it and run `docker compose up -d`.

## If the database is read-only

If you see `SQLITE_READONLY`, the container user cannot write the mounted
database. Run the command as the user that owns `runtime/`:

```bash
docker compose exec --user "$(id -u):$(id -g)" addons \
  node scripts/reset-password.js <username>
```

Or fix ownership on the host:

```bash
sudo chown -R "$(id -u):$(id -g)" runtime
```

## Notes

- This preserves the account's username and content. It does not recover the
  original password.
- Never commit a real password or password hash to the repository.
- The app must be built with the current `scripts/` directory for the helper to
  exist inside the container: `docker compose up -d --build`.
