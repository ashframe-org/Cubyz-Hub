# Run Cubyz Hub

## Configure

```bash
cp .env.example .env
```

Set in `.env`:

```ini
DOMAIN=https://your.domain
SESSION_SECRET=<openssl rand -hex 32>
ADMIN_USERNAME=yourusername
```

HTTPS is required for login. Session cookies are `Secure` in production, so plain HTTP will not keep a login.

## Build and start

```bash
docker compose up -d --build
```

## Rebuild

```bash
docker compose up -d --build
```

Clean rebuild:

```bash
docker compose build --no-cache && docker compose up -d
```

## Logs, restart, stop

```bash
docker compose logs -f --tail=100
docker compose restart
docker compose down
```

## Port forwarding and HTTPS

The app listens on `127.0.0.1:3000`. Do not expose it directly.

Caddy:

```caddyfile
your.domain {
    reverse_proxy 127.0.0.1:3000
}
```

- Open TCP 80 and 443 on the host firewall.
- Forward TCP 80 and 443 on the router to this host, or use Cloudflare Tunnel.
- Cloudflare DNS: proxy the record and set SSL/TLS to **Full (strict)**.
- Set `DOMAIN` to the same `https://` URL.

## Direct port

Change `compose.yaml`:

```yaml
ports:
  - "3000:3000"
```

Then open TCP 3000 on the firewall and forward TCP 3000 on the router.

Login will not work over plain HTTP. Use HTTPS.

## Passwords

List users:

```bash
docker compose exec addons node scripts/reset-password.js --list
```

Reset a user (prints a temporary password and clears their sessions):

```bash
docker compose exec addons node scripts/reset-password.js <username>
```

Set a specific password:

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

## Admin

Set `ADMIN_USERNAME` in `.env` to a registered username, then:

```bash
docker compose up -d
```

## Notes

- Existing usernames are reserved. Reset the account instead of registering it again.
- Passkeys and server API tokens are not included. Reissue them.
- Cubbie binaries and official models are not in this repository.
- Manual database reset: see `PASSWORD-RESET.md`.
