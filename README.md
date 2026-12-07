# PieCard

Team-Chat, mandantenfähig: jeder Tenant hat eine eigene Domain, der Host-Header wählt den Workspace. Stand: Meilenstein M1 (Tenants, Auth, Kontoverwaltung, Unterhaltungen, Echtzeit-Nachrichten, Sidebar, Hell/Dunkel).

## Setup

Voraussetzungen: Node 24, pnpm 12, Docker.

```sh
cp .env.example .env
docker compose up -d          # Postgres :5445, Redis :6390
pnpm install
pnpm db:migrate
pnpm piecard tenant create --domain localhost --admin admin@example.com --name "Studio Nord"
pnpm dev                      # web :3000, realtime :3001
```

`tenant create` gibt den Einladungslink des Admins aus (7 Tage gültig). Ohne `SMTP_URL` landen Mails (Einladungen, Magic Links) im Log des Web-Servers.

## Tests

```sh
pnpm test                      # Unit-Tests (node --test)
pnpm --filter web e2e          # Playwright
```

E2E nutzt den Tenant `127.0.0.1` (wird bei jedem Lauf neu angelegt); der Dev-Tenant `localhost` bleibt unberührt. Laufen keine Server, baut und startet Playwright die Produktions-Server. `E2E_URL` setzt eine andere Basis-URL, z. B. `E2E_URL=http://127.0.0.1:3100`.

## Architektur

- `apps/web`: Next.js 16 (App Router, Server Actions), Drizzle + postgres.js.
  - Mandantentrennung per Row Level Security: `withTenant()` setzt `app.workspace_id` pro Transaktion. Die App verbindet sich als `piecard_app` (weder Owner noch Superuser), damit RLS greift. Migrationen und CLI laufen als Owner `piecard`.
  - Auth: Passwort (scrypt), Magic Link (15 min), Einladungen (7 Tage), TOTP-2FA, Sessions als gehashte Tokens im Cookie `pc_session`. Rate-Limit per Redis.
- `apps/realtime`: WebSocket-Server. Prüft ein HMAC-Token (60 s, von web ausgestellt) und verteilt Events aus dem Redis-Kanal `piecard:events` an die Sockets der Empfänger. Kein DB-Zugriff.
- Nach jedem (Re-)Connect holt der Client verpasste Nachrichten nach. Doppelte Sends verhindert ein Unique-Constraint auf `(author_id, client_id)`.

## Deployment

`output: 'standalone'`. Traefik routet `/rt` auf der Tenant-Domain zum Realtime-Service; dafür `NEXT_PUBLIC_REALTIME_URL=/rt` setzen (der Server ignoriert den Pfad, kein Strip-Prefix nötig). Traefik setzt `X-Forwarded-Host`/`-Proto`, daraus leitet web Tenant und Origin ab. Dockerfiles und Staging folgen.

## Abweichungen von der Spec

- **Kein Turborepo.** Zwei Apps, `pnpm -r` reicht.
- **Konten pro Tenant, keine Membership-Tabelle.** `user` hat `workspace_id` und `role`; wer in zwei Tenants ist, hat zwei Konten. Das ist einfacher, und RLS deckt so auch die Nutzer ab.
- **Realtime nur als Redis-Fan-out ohne DB.** Rechte prüft web vor dem Publish; der Realtime-Service muss keine Daten kennen.
- **2FA-Einrichtung ohne QR-Code.** Secret als Text plus `otpauth://`-Link, keine zusätzliche Dependency.
- **Gäste** zählen bis M4 als 0; Gästeräume lassen sich anlegen, Gast-Konten gibt es noch nicht.
- **Später:** weitere Settings-Bereiche, Markdown, Entwürfe, Tipp-Indikator, Präsenz, Suche, TOTP-Replay-Schutz, Dockerfiles/Staging.
