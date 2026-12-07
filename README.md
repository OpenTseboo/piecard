# PieCard

Team-Chat, mandantenfähig: jeder Tenant hat eine eigene Domain, der Host-Header wählt den Workspace. Stand: Meilenstein M2. M1: Tenants, Auth, Kontoverwaltung, Unterhaltungen, Echtzeit-Nachrichten, Sidebar, Hell/Dunkel. M2: Antwort mit Zitat, Reaktionen, Threads, Anhänge, Sprachnachrichten mit Transkript, Gelesen-Status, Suche (⌘K), Bearbeiten/Löschen.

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
- Anhänge: `POST /api/upload` streamt den Body auf die Platte (`UPLOAD_DIR`, max. 100 MB, 60 Uploads/h), `GET /api/files/<id>` liefert nur an Teilnehmer der Unterhaltung (Range für Audio, HTML/SVG nur als Download). `sendMessage` bindet fertige Uploads an die Nachricht. Sprachnachrichten (Opus, max. 10 min) transkribiert nach dem Upload ein Whisper-Container (`TRANSCRIBE_URL`, abschaltbar per `workspace.transcripts`); das fertige Transkript kommt als Message-Update über Realtime.
- Nach jedem (Re-)Connect holt der Client verpasste Nachrichten nach. Doppelte Sends verhindert ein Unique-Constraint auf `(author_id, client_id)`.

## Installation (Self-Hosting)

Ein Befehl installiert und aktualisiert, ohne Quellcode, Node oder Build auf dem Server:

```sh
curl -fsSL https://raw.githubusercontent.com/OpenTseboo/piecard/master/install.sh | APP_BASE_URL=https://chat.example.com ADMIN_EMAIL=you@example.com sh
```

- Legt `./piecard/` mit `docker-compose.yml` (aus `docker-compose.selfhost.yml`) und einer `.env` mit Zufallspasswörtern an. Eine vorhandene `.env` bleibt unverändert.
- Startet `ghcr.io/opentseboo/piecard` zweimal (web und realtime), dazu Postgres, Redis und Watchtower (Updates stündlich, nur für die App-Container).
- web migriert bei jedem Start (`scripts/migrate.ts`, idempotent) und legt dabei die App-Rolle an.
- Beim ersten Lauf legt das Skript den ersten Tenant für die Domain aus `APP_BASE_URL` an und gibt den Einladungslink des Admins aus.
- Weitere Tenants: `docker compose exec web node scripts/piecard.ts tenant create --domain <domain> --admin <mail>`.

Ports: web `APP_PORT` (3000), realtime `RT_PORT` (3001). Hinter einem HTTPS-Proxy routet man `/rt` auf jeder Tenant-Domain zum Realtime-Port (`REALTIME_URL=/rt`, Pfad wird ignoriert, kein Strip-Prefix nötig). Ohne Proxy verbindet sich der Browser direkt mit `ws://<host>:3001`. Der Proxy muss `X-Forwarded-Host`/`-Proto` setzen (Traefik und Caddy tun das), daraus leitet web Tenant und Origin ab.

Das Image baut `.github/workflows/image.yml` bei jedem Push auf `master`.

## Abweichungen von der Spec

- **Kein Turborepo.** Zwei Apps, `pnpm -r` reicht.
- **Konten pro Tenant, keine Membership-Tabelle.** `user` hat `workspace_id` und `role`; wer in zwei Tenants ist, hat zwei Konten. Das ist einfacher, und RLS deckt so auch die Nutzer ab.
- **Realtime nur als Redis-Fan-out ohne DB.** Rechte prüft web vor dem Publish; der Realtime-Service muss keine Daten kennen.
- **2FA-Einrichtung ohne QR-Code.** Secret als Text plus `otpauth://`-Link, keine zusätzliche Dependency.
- **Anhänge auf lokalem Volume statt S3.** `lib/files.ts` speichert unter `UPLOAD_DIR` (`<workspace>/<uuid>`); Transkription läuft per `after()` im Web-Prozess statt in einer Job-Queue.
- **Emoji-Picker mit kuratierter Auswahl** (DE/EN-Stichwörter) statt vollem Unicode-Katalog, keine Dependency.
- **Ungebundene Uploads** (hochgeladen, nie gesendet) werden noch nicht aufgeräumt; ein Transkript bleibt leer, wenn der Server mitten im Job neu startet.
- **Gäste** zählen bis M4 als 0; Gästeräume lassen sich anlegen, Gast-Konten gibt es noch nicht.
- **Später:** weitere Settings-Bereiche, Markdown, Entwürfe, Tipp-Indikator, Präsenz, TOTP-Replay-Schutz.
