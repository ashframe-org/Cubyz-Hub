# Cubyz Hub — community self-hosting snapshot

This branch is a self-hostable snapshot of the live Cubyz Hub site, including the
community database and player uploads. Account credentials and private records
were intentionally removed before publishing.

## What is included

- The Cubyz Hub app source (AGPL-3.0-only).
- `runtime/cubyzhub.db`: 111 users, 35 addons, 21 models, 5 servers, plus forum,
  comments, likes, follows, versions and other community content.
- `runtime/uploads/`, `runtime/avatars/`, `runtime/banners/` and
  `runtime/creator-data/`.
- `Dockerfile`, `compose.yaml`, `scripts/` and database init/backup helpers.

## What was removed

- `.env` and the production `SESSION_SECRET`.
- `runtime/data/sessions.sqlite` (session keys).
- Every account password (replaced with an unknown random value), security
  questions, security answers and recovery-code hashes.
- Passkeys and `server_api_tokens`.
- Private notifications, creator invites, feedback and active-session metrics.
- Server player-name lists.
- `public/downloads/` (Cubbie binaries) and `public/models-official/`
  (third-party assets) are not part of this repository.

## Run it

```bash
cp .env.example .env
# Set a new SESSION_SECRET, for example:
#   SESSION_SECRET=$(openssl rand -hex 32)
# Set DOMAIN to the public URL, and ADMIN_USERNAME to your account name.
docker compose up -d --build
```

The app listens on `127.0.0.1:3000`. Put Caddy, nginx or another reverse proxy
in front of it, for example:

```caddyfile
addons.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

## Accounts

Existing users cannot log in with their old passwords: all password hashes,
security answers and recovery codes were removed. They can register again, or
the host can reset a chosen account directly in the database.

To make a new account the changelog admin:

1. Register a new account.
2. Set `ADMIN_USERNAME=<that username>` in `.env`.
3. Recreate the container: `docker compose up -d`.

Server owners must reissue their server API tokens. Passkeys must be
re-registered.

See [PASSWORD-RESET.md](PASSWORD-RESET.md) for listing users and resetting a
password.

## Notes

- The database is a community content snapshot, not a production backup.
- Branding and trademark terms are described in `BRAND.md`; the code is
  AGPL-3.0-only.
- This is a snapshot branch: do not pull it over a live `runtime/` directory
  without backing that directory up first.
