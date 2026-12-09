# PieCard

Team-Chat, mandantenfähig: jeder Tenant hat eine eigene Domain, der Host-Header wählt den Workspace. Stand: Meilenstein M5 (Web-Teil und Desktop-App). M1: Tenants, Auth, Kontoverwaltung, Unterhaltungen, Echtzeit-Nachrichten, Sidebar, Hell/Dunkel. M2: Antwort mit Zitat, Reaktionen, Threads, Anhänge, Sprachnachrichten mit Transkript, Gelesen-Status, Suche (⌘K), Bearbeiten/Löschen. M3: Audio-/Video-Calls über LiveKit mit E2EE, Klingeln mit Ablehnen per Nachricht, Bildschirmfreigabe, gemeinsames Malen auf dem geteilten Bildschirm, Chat im Call, Moderation. M4: Gast-Links (nur Call oder Call + Raum, Gültigkeit, Nutzungen, Passcode, per E-Mail), Beitritt im Browser ohne Konto, Warteraum mit Zulassen/Ablehnen, Gast-Konten für Räume, Gast-Richtlinie und Protokoll unter Einstellungen → Gäste. M5 (Web): Klingeltöne (5 mitgeliefert, eigene hochladen), Ausnahmen pro Person und Raum (Ton, Nachrichten-Stufe, Durchklingeln), Nicht stören (manuell im Konto-Menü oder nach Zeitplan, Wiederholungsanrufe klingeln durch), Nachrichtenton und Desktop-Benachrichtigungen unter Einstellungen → Töne & Klingeltöne. Desktop-App (`apps/desktop`, Tauri): Server-Verbindung mit Erkennung über `/.well-known/piecard.json`, mehrere Workspaces, Gast-Links per `piecard://join`, Markierungen als Overlay auf dem eigenen Bildschirm, Auto-Update.

## Setup

Voraussetzungen: Node 24, pnpm 12, Docker.

```sh
cp .env.example .env
docker compose up -d          # Postgres :5445, Redis :6390, LiveKit :7880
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

E2E nutzt den Tenant `127.0.0.1` (Calls `127.0.0.3`, Gäste `127.0.0.4`, Töne `127.0.0.5`; diese brauchen den LiveKit-Container) (wird bei jedem Lauf neu angelegt); der Dev-Tenant `localhost` bleibt unberührt. Laufen keine Server, baut und startet Playwright die Produktions-Server. `E2E_URL` setzt eine andere Basis-URL, z. B. `E2E_URL=http://127.0.0.1:3100`.

## Architektur

- `apps/web`: Next.js 16 (App Router, Server Actions), Drizzle + postgres.js.
  - Mandantentrennung per Row Level Security: `withTenant()` setzt `app.workspace_id` pro Transaktion. Die App verbindet sich als `piecard_app` (weder Owner noch Superuser), damit RLS greift. Migrationen und CLI laufen als Owner `piecard`.
  - Auth: Passwort (scrypt), Magic Link (15 min), Einladungen (7 Tage), TOTP-2FA, Sessions als gehashte Tokens im Cookie `pc_session`. Rate-Limit per Redis.
- `apps/realtime`: WebSocket-Server. Prüft ein HMAC-Token (60 s, von web ausgestellt) und verteilt Events aus dem Redis-Kanal `piecard:events` an die Sockets der Empfänger. Kein DB-Zugriff.
- Anhänge: `POST /api/upload` streamt den Body auf die Platte (`UPLOAD_DIR`, max. 100 MB, 60 Uploads/h), `GET /api/files/<id>` liefert nur an Teilnehmer der Unterhaltung (Range für Audio, HTML/SVG nur als Download). `sendMessage` bindet fertige Uploads an die Nachricht. Sprachnachrichten (Opus, max. 10 min) transkribiert nach dem Upload ein Whisper-Container (`TRANSCRIBE_URL`, abschaltbar per `workspace.transcripts`); das fertige Transkript kommt als Message-Update über Realtime.
- Calls: `startCall` legt eine `call`-Zeile und einen LiveKit-Raum `<workspace>.<call>` an; web signiert die Raum-Tokens nur für Mitglieder der Unterhaltung. Der Webhook `/api/livekit` pflegt `call.participants` (der Letzte, der geht, beendet den Call). Medien und Datenkanal (Malen, Cursor, Reaktionen) sind Ende-zu-Ende verschlüsselt (AES-GCM, Schlüssel pro Call aus der DB). Env: `LIVEKIT_URL` (Server-API), `LIVEKIT_PUBLIC_URL` (wss für Browser), `LIVEKIT_API_KEY`/`_SECRET`. `LIVEKIT_PUBLIC_URL` darf ein Pfad sein (`/lk`), dann gilt der Host der Seite. LiveKit braucht TCP 7881 und UDP 7882 offen und einen Webhook auf `/api/livekit` (in den Compose-Dateien vorkonfiguriert).
- Nach jedem (Re-)Connect holt der Client verpasste Nachrichten nach. Doppelte Sends verhindert ein Unique-Constraint auf `(author_id, client_id)`.

## Installation (Self-Hosting)

Ein Befehl installiert und aktualisiert, ohne Quellcode, Node oder Build auf dem Server:

```sh
curl -fsSL https://raw.githubusercontent.com/OpenTseboo/piecard/master/install.sh | APP_BASE_URL=https://chat.example.com ADMIN_EMAIL=you@example.com sh
```

- Legt `./piecard/` mit `docker-compose.yml` (aus `docker-compose.selfhost.yml`) und einer `.env` mit Zufallspasswörtern an. Eine vorhandene `.env` bleibt unverändert.
- Startet `ghcr.io/opentseboo/piecard` zweimal (web und realtime), dazu Postgres, Redis, LiveKit (Calls), Whisper (Transkripte) und Watchtower (Updates stündlich, nur für die App-Container).
- web migriert bei jedem Start (`scripts/migrate.ts`, idempotent) und legt dabei die App-Rolle an.
- Beim ersten Lauf legt das Skript den ersten Tenant für die Domain aus `APP_BASE_URL` an und gibt den Einladungslink des Admins aus.
- Weitere Tenants: `docker compose exec web node scripts/piecard.ts tenant create --domain <domain> --admin <mail>`.

Ports: web `APP_PORT` (3000), realtime `RT_PORT` (3001), LiveKit-Signaling `LK_PORT` (7880), LiveKit-Medien TCP 7881 und UDP 7882 (in der Firewall öffnen). Hinter einem HTTPS-Proxy routet man auf jeder Tenant-Domain `/rt` zum Realtime-Port (`REALTIME_URL=/rt`, Pfad wird ignoriert, kein Strip-Prefix nötig) und `/lk` mit Strip-Prefix zum LiveKit-Port (`LIVEKIT_PUBLIC_URL=/lk`). Ohne Proxy verbindet sich der Browser direkt mit `ws://<host>:3001` und `ws://<host>:7880`. LiveKit ermittelt die öffentliche IP per STUN; im LAN ohne Internet braucht es `rtc.node_ip` in `LIVEKIT_CONFIG`. Ein erneuter Lauf des Installers ergänzt bei älteren Installationen `LIVEKIT_API_SECRET` in der `.env`. Der Proxy muss `X-Forwarded-Host`/`-Proto` setzen (Traefik und Caddy tun das), daraus leitet web Tenant und Origin ab.

Das Image baut `.github/workflows/image.yml` bei jedem Push auf `master`.

### Telefon (SIP)

Optional und standardmäßig aus. Anrufe vom und zum Telefonnetz laufen über Asterisk (registriert sich beim Anbieter) und LiveKit SIP.

- Aktivieren: Der Installer fragt beim ersten Lauf „Telefon (SIP) einrichten? [j/N]“. Nicht interaktiv: `PIECARD_PHONE=1`. Er schreibt `COMPOSE_PROFILES=phone`, `PHONE_ENABLED=1`, `SIP_SECRET`, `SIP_HOOK_SECRET`, `AMI_PASSWORD`, `LIVEKIT_SIP_PASSWORD` und `EXTERNAL_IP` (öffentliche IPv4, per ipify erkannt oder mit `EXTERNAL_IP=<ip>` vorgegeben) in die `.env`. Bei einer bestehenden Installation diese Werte von Hand in die `.env` setzen (Geheimnisse mit `openssl rand -hex 32`) und `docker compose up -d` ausführen.
- Danach pro Arbeitsbereich die Telefonie einschalten (`workspace.phone`) und unter Einstellungen ein SIP-Konto anlegen.
- Firewall: UDP 10000-10100 (RTP) öffnen. Die SIP-Ports bleiben intern, Asterisk registriert sich ausgehend. `EXTERNAL_IP` muss die öffentliche Adresse sein, sonst bleibt das Audio stumm.
- Coolify (`docker-compose.prod.yml`): Profil über die Umgebungsvariable `COMPOSE_PROFILES=phone` einschalten, dazu `PHONE_ENABLED=1` und `EXTERNAL_IP`.
- Ausgehend sind Sonderziele standardmäßig gesperrt; pro Konto abschaltbar. Höchstens 10 Anrufe pro Minute und 2 gleichzeitig pro Benutzer.
- Eingehende Anrufe werden beim Anbieter erst angenommen, wenn ein Mensch in PieCard annimmt. Ist kein Gerät online, hört der Anrufer „besetzt“; nach 45 Sekunden ohne Annahme „keine Antwort“.

Beispiel easybell (Cloud PBX), so getestet:

| Feld | Wert |
|---|---|
| Server | `pbx.easybell.de` |
| Domain (optional) | `sip.easybell.de` |
| Transport | TLS, Port 5061 (easybell nutzt dann SRTP, PieCard stellt das automatisch ein) |
| Benutzername | der Benutzerteil der SIP-Adresse des easybell-Kontos |
| Nummer | im E.164-Format, z. B. `+4922112345678` |

Hinweis: Die eigene Nummer zu unterdrücken (CLIR) funktioniert bei easybell noch nicht.

## Desktop-App

`apps/desktop` ist eine dünne Tauri-Hülle: Die lokale Seite `src/index.html` wählt den Server, danach zeigt das Fenster die Web-App des Tenants. Änderungen an der Web-App brauchen deshalb kein neues App-Release. Eigener Code nur für Server-Wahl, Deep Links (`piecard://join/<slug-token>?domain=<tenant>`) und das Overlay (`overlay`/`overlay_strokes`, die einzigen Befehle, die Server-Seiten aufrufen dürfen; Web-Seite: `lib/desktop.ts`, `app/overlay`).

```bash
cd apps/desktop && npm ci
npx tauri dev                      # Linux braucht libwebkit2gtk-4.1-dev
cd src-tauri && cargo test         # Deep-Link-Prüfung
```

Rust 1.85 lokal: neue Abhängigkeiten mit `CARGO_RESOLVER_INCOMPATIBLE_RUST_VERSIONS=fallback cargo update` auflösen.

**Release und Auto-Update:** Version in `tauri.conf.json`, `Cargo.toml` und `package.json` erhöhen, Tag `desktop-v<version>` pushen. `.github/workflows/desktop.yml` baut Windows, macOS (universal) und Linux (AppImage), signiert die Updates und legt sie samt `latest.json` als Release in diesem (öffentlichen) Repo ab. Die App prüft beim Start (und über das Menü „Nach Updates suchen“) `releases/latest/download/latest.json`, installiert und startet neu; ohne Token oder Login. Das neueste Release des Repos muss deshalb immer ein Desktop-Release sein. Secrets: `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (leer). Ohne den privaten Schlüssel lassen sich installierte Apps nie mehr aktualisieren: sicher aufbewahren.

## Abweichungen von der Spec

- **Kein Turborepo.** Zwei Apps, `pnpm -r` reicht.
- **Konten pro Tenant, keine Membership-Tabelle.** `user` hat `workspace_id` und `role`; wer in zwei Tenants ist, hat zwei Konten. Das ist einfacher, und RLS deckt so auch die Nutzer ab.
- **Realtime nur als Redis-Fan-out ohne DB.** Rechte prüft web vor dem Publish; der Realtime-Service muss keine Daten kennen.
- **2FA-Einrichtung ohne QR-Code.** Secret als Text plus `otpauth://`-Link, keine zusätzliche Dependency.
- **Anhänge auf lokalem Volume statt S3.** `lib/files.ts` speichert unter `UPLOAD_DIR` (`<workspace>/<uuid>`); Transkription läuft per `after()` im Web-Prozess statt in einer Job-Queue.
- **Emoji-Picker mit kuratierter Auswahl** (DE/EN-Stichwörter) statt vollem Unicode-Katalog, keine Dependency.
- **Ein Transkript bleibt leer,** wenn der Server mitten im Job neu startet.
- **Gäste sind `user`-Zeilen mit Rolle `guest`,** keine eigene Tabelle. Status `invited` = im Warteraum, `active` = zugelassen, `disabled` = abgelehnt, widerrufen oder Call vorbei. Call-Gäste bekommen eine Platzhalter-Adresse (`guest-<id>@guest.invalid`), Raum-Gäste geben ihre E-Mail an und erhalten einen Login-Link (7 Tage). Im Raum: Teilnehmer-Rolle `guest` bzw. `call_guest` (nur für die Dauer des Calls) und `participant.history_from` als Untergrenze für sichtbare Nachrichten.
- **Link-Token = HMAC(`REALTIME_SECRET`, Link-ID),** 128 bit; gespeichert wird nur der SHA-256. So lässt sich ein aktiver Link später erneut kopieren. Wer `REALTIME_SECRET` ändert, macht alle Gast-Links ungültig.
- **E2EE-Schlüssel rotiert nur, wenn ein Call-Gast geht** (oder der Call endet), nicht bei jedem Beitritt. Ein Gast, der neu dazukommt, bekommt den laufenden Schlüssel; Verlauf vor dem Beitritt gibt es im Call nicht.
- **Ein kurzer Verbindungsabbruch wirft Call-Gäste raus** (das Verlassen-Webhook deaktiviert sie); sie brauchen dann einen neuen Link.
- **Warteraum nur bei laufendem Call.** Ohne Call kann niemand hereinlassen; Raum-Links ohne Warteraum funktionieren auch ohne Call.
- **Zitiert ein Mitglied eine alte Nachricht,** sieht ein Raum-Gast ohne Verlaufsrecht den Ausschnitt im Zitat.
- **Gäste aufräumen:** 30 Tage nach Ende (Status `disabled`, gemessen an der letzten Aktivität) werden Name, Adresse, Firma, Sitzungen und Raum-Mitgliedschaften entfernt; die Zeile bleibt mit dem Namen „Ehemaliger Gast“ (fest, nicht übersetzt), damit Nachrichten erhalten bleiben. Danach ist die Adresse für einen neuen Gast-Zugang frei.
- **Kein Hintergrund-Weichzeichner.** `@livekit/track-processors` lädt MediaPipe vom CDN; kommt mit eigenem Hosting der Modelle.
- **Freigabe zeigt „Bildschirm“ statt Fenstertitel.** Browser geben den Titel nicht heraus.
- **Mitgelieferte Klingeltöne synthetisch** (WebAudio-Muster in `components/tones.ts`), keine Audiodateien. Die Mobile-Apps brauchen echte Dateien (iOS: Library/Sounds) und rendern sie dann aus diesen Mustern.
- **Eigene Klingeltöne unverarbeitet:** kein Kürzen auf 30 s, kein −16 LUFS, kein AAC/Opus (kein ffmpeg im Image). Der Player spielt die ersten 30 s in Schleife; kein „Zuschneiden“ mit Wellenform.
- **Ton-Einstellungen als jsonb** (`user.sounds`, Logik in `lib/sounds.ts`), keine eigene Ausnahmen-Tabelle. Geräte laden sie über das Realtime-Ereignis `sounds` neu.
- **Nicht stören und Klingeltonwahl entscheidet der Client;** der Zeitplan gilt in der Zeit des Geräts. Wiederholungsanrufe zählt jedes Gerät selbst (`localStorage`).
- **Erwähnungen sind Text** (`@Voller Name` aus der Auswahl im Composer, `@Vorname` geht auch), keine IDs in der Nachricht; hervorgehoben werden Namen der Mitglieder. `@raum` (oder `@room`) erwähnt alle in der Unterhaltung; die Auswahl bietet es an, sobald mehr als eine andere Person mitliest. Eine Umbenennung lässt alte Erwähnungen unmarkiert. Nachrichten-Stufe pro Unterhaltung wird über die Ausnahmen gesetzt (Raum-Zeile), nicht im Raum selbst.
- **Nicht im Web:** Klingeln auf Lautsprecher/Headset wählen (`setSinkId` fehlt in Firefox/Safari), Vibration, Push mit 2-Min-Inaktivität. Das kommt mit den Apps.
- **Desktop-App ohne eigene React-Oberfläche:** Sie zeigt die Web-App des Servers statt gebündelter UI-Komponenten. Anmeldung auf der Login-Seite des Servers, nicht auf dem Connect-Screen. Keine Workspace-Leiste: Wechsel über Menü „Workspaces …“ (Strg/⌘+Umschalt+O), beim Start öffnet der zuletzt genutzte.
- **Overlay deckt den Hauptbildschirm ab** (Wayland: Vollbild); bei Freigabe eines Fensters oder zweiten Monitors sitzen die Striche falsch. Unter Linux erscheint es in der eigenen Aufnahme (kein Aufnahmeschutz).
- **Desktop-App noch ohne Code-Signing** (Windows SmartScreen, macOS Gatekeeper warnen) und ohne native Benachrichtigungen; Updates nur beim Start.
- **TODO Mobile:** WebView-Hülle wie Desktop, nativ nur CallKit/ConnectionService, VoIP-Push und Töne in Library/Sounds (weicht von der Spec ab: kein volles React Native). Dafür ffmpeg-Transcoding der eigenen Töne.
- **Klingel-Timeout (45 s) per `after()` im Web-Prozess** statt Job-Queue; ein Neustart in dem Fenster lässt den verpassten Anruf aus.
- **Markierungen sieht der Teilende im Browser nur in der PieCard-Vorschau;** auf dem echten Bildschirm nur in der Desktop-App.
- **Mobile und Desktop-Teile des Call-Screens** folgen mit den jeweiligen Apps.
- **Handy-Ansicht der Web-App (bis 700 px):** `/` zeigt die Liste mit der Leiste unten, jede andere Seite füllt den Bildschirm mit Zurück-Knopf; Einstellungen als Tab-Leiste. Die Details-Spalte öffnet sich unter 1100 px über den Knopf im Kopf (`?details=1`) als Overlay. „Alle klingeln lassen“ ist auf dem Handy ausgeblendet. Breite Bildschirme springen von `/` per Client-Redirect zur neuesten Unterhaltung.
- **Aufräum-Job im Web-Prozess** (`lib/cleanup.ts`, gestartet über `instrumentation.ts`, stündlich, erster Lauf 1 min nach dem Start) statt eines Job-Runners: löscht Uploads ohne `message_id` nach 24 h (Zeile und Datei), dazu Dateien in `UPLOAD_DIR`, auf die keine Zeile mehr zeigt (Anhang, Klingelton, Profilbild; z. B. nach Abbruch zwischen Schreiben und Insert oder nach dem Löschen eines Workspace), sobald sie älter als 24 h sind. Angefasst werden nur Einträge der Form `<uuid>/<uuid>`. Er stößt Transkripte erneut an, die nach einem Neustart länger als 35 min auf `null` stehen, und räumt Gäste auf. Alle Schritte sind idempotent, mehrere Instanzen wiederholen nur Arbeit.
- **Einstellungen → Profil und Geräte:** Anzeigename und Passwort ändern (ein neues Passwort meldet alle anderen Geräte ab, 10 Versuche/h). Geräte zeigt die Sitzungen mit grob erkanntem Browser und System; einzelne oder alle anderen abmelden. 2FA selbst einschalten gibt es nicht, nur per Admin-Vorgabe.
- **Einstellungen speichern sofort:** Jede Seite besteht aus Gruppen mit Zeilen (`components/SettingsUi.tsx`); Formulare in `AutoForm` senden bei Änderung (Textfelder nach 800 ms) und bestätigen mit einem Toast (`components/Toast.tsx`). Nur Passwort ändern hat einen eigenen Knopf.
- **Personen:** Avatar oder Name (Nachricht, Details, DM-Kopf) öffnet die Profilkarte (`components/Person.tsx`, eine Instanz im Root-Layout): Rolle bzw. Gast-Firma, Online/zuletzt aktiv, gemeinsame Unterhaltungen, Nachricht und Anrufen (legt die DM bei Bedarf an). Auf dem Handy als Sheet unten. Der DM-Kopf zeigt den Status statt der Mitgliederzahl; jede Unterhaltung beginnt mit einem Intro.
- **Sidebar und Rückmeldung:** Jede Unterhaltung zeigt die neueste Nachricht und ihre Zeit (eine Unterabfrage in `listConversations`, live über das `message`-Ereignis; Bearbeiten/Löschen der neuesten erst nach dem nächsten Laden). Icon-Knöpfe zeigen ihr `aria-label` als Tooltip (nur CSS). Menüs, Details-Overlay und Profilkarte blenden kurz ein, außer bei „Bewegung reduzieren“.
- **Präsenz nur im Speicher des Realtime-Dienstes:** online = offener Socket, „Nicht stören“ meldet der Client über den Socket. Keine Abwesend-Erkennung, nur eine Realtime-Instanz möglich. Gäste sehen keine Präsenz anderer.
- **Tipp-Indikator über eine Server-Action** (höchstens alle 3 s), die Mitgliedschaft prüft und an die anderen Mitglieder verteilt.
- **Entwürfe nur lokal** (`localStorage` pro Unterhaltung und Thread), kein Abgleich zwischen Geräten.
- **Composer als WYSIWYG-Editor (Tiptap),** gespeichert wird Markdown (`components/Editor.tsx`). Enter sendet, Umschalt+Enter macht einen neuen Absatz bzw. Listenpunkt; Markdown-Kürzel (`- `, `1. `, `[ ] `, `# `, `> `, ` ``` `, `**…**`) und Strg+B/I gehen. Eingefügte Bilder werden hochgeladen und stehen im Text (`![](/api/files/<id>)`), mit der Nachricht gebunden und nicht noch einmal als Anhang gezeigt; nur eigene Uploads werden als Bild angezeigt, fremde Bild-URLs als Link. Die Anzeige (`lib/markdown.ts`, Baum statt HTML) kann Absätze, Überschriften (bis `###`), Zitate, verschachtelte Listen, Checklisten, Code, Links und Bilder. Checklisten sind geteilt: Jedes Mitglied kann abhaken (`toggleTask`, ohne „bearbeitet“). Vorschau, Benachrichtigung und Zitat zeigen Klartext (`plain()`). Im Bearbeiten-Feld kein Bild-Einfügen. Auf dem Handy scrollt die Toolbar.
- **Profilbild:** Der Browser schneidet das Bild quadratisch zu und skaliert es auf 256 px (kein Bild-Paket auf dem Server), `POST /api/avatar` speichert es (JPEG/PNG/WebP, max. 2 MB) unter `user.avatar_key`. Angezeigt wird es über eine CSS-Regel pro Nutzer im Root-Layout (`components/AvatarStyles.tsx`) auf jedem `<Avatar data-u>`; andere sehen ein neues Bild nach dem nächsten Laden. Beim Aufräumen alter Gäste wird es gelöscht.
- **Lesebestätigung bei „Nicht stören“:** Der eigene Lesestand (`last_read_message_id`, für Ungelesen) und der sichtbare (`seen_message_id`, für „Gesehen von“) sind getrennt. Während „Nicht stören“ bewegt sich nur der eigene; erst beim nächsten Lesen danach sehen andere die Bestätigung. Eine eigene Nachricht setzt beide.
- **„Als offline anzeigen“** (Kontomenü: 1 Stunde, bis morgen 8 Uhr, bis ausgeschaltet) steht als `offlineUntil` in `user.sounds`. Der Server prüft es selbst: `markRead` sendet keine Bestätigung, `typing` verteilt nichts, „Zuletzt aktiv“ bleibt stehen. Der Realtime-Dienst meldet `offline`, sobald ein Socket des Nutzers sich versteckt (`?offline=1` schon beim Verbinden, danach `{type:'offline'}`). Nachrichten, Anrufe und Klingeln kommen normal an; wer schreibt, setzt wie bei „Nicht stören“ seinen Lesestand sichtbar.
- **Status-Text** (Kontomenü, mit Vorschlägen): löscht sich nach 1 Stunde, heute Abend, Ende der Woche oder nie (`user.status_text`/`status_until`, abgelaufene werden beim Lesen ignoriert). Sichtbar auf der Profilkarte und im DM-Kopf, nicht für Gäste; andere sehen eine Änderung beim nächsten Öffnen.
- **„Später erinnern“** (Nachrichtenmenü: 20 Minuten, 1 Stunde, 3 Stunden, morgen 9 Uhr) legt eine private Erinnerung an (`reminder`, eine pro Nachricht und Person). Sie feuert in jedem offenen Client per Timer (Ton, Toast, Benachrichtigung), es gibt keinen Server-Job und noch keinen Push. Die Sidebar zeigt „Erinnerungen“ mit der Zahl der fälligen, `/later` listet fällige und geplante; „Erledigt“ löscht sie.
- **Später:** Settings-Bereiche Audio & Video und Aufbewahrung, 2FA selbst einschalten, TOTP-Replay-Schutz.
- **Konten als Admin bearbeiten** (Einstellungen → Konten): Name und E-Mail im Bereich „Bearbeiten“ (auch das eigene Konto), Rolle, Status und 2FA im Zeilenmenü. „Passwort zurücksetzen“ schickt einen Link zum Setzen eines neuen Passworts (24 Stunden, gleiche Seite wie die Einladung); das alte gilt bis dahin weiter. Wer über so einen Link ein Passwort setzt, wird auf allen anderen Geräten abgemeldet. „Überall abmelden“ beendet alle Sitzungen sofort.
- **Konto selbst löschen** (Einstellungen → Profil, nicht für Gäste, mit Passwort bestätigt): sofort und endgültig. Wie bei Gästen bleibt die Zeile anonymisiert als „Gelöschtes Konto“ (Adresse `deleted-<id>@deleted.invalid`, die echte Adresse ist wieder frei); Passwort, 2FA, Profilbild, Status, Einstellungen, eigene Klingeltöne, Erinnerungen und alle Sitzungen gehen. Nachrichten, Reaktionen und 1:1-DMs bleiben, aus Räumen und Gruppen-DMs fliegt das Konto. Der letzte aktive Admin kann sich nicht löschen. In der Kontenliste der Admins erscheinen gelöschte Konten nicht mehr.
- **MCP-Server** (`app/api/mcp/route.ts`, Streamable HTTP ohne Sitzung, nur JSON-Antworten): KI-Clients handeln als der Nutzer, dem das Token gehört. Jedes Tool ruft dieselben Server-Actions wie die Web-App, also gelten dieselben Rechte, Limits und Live-Ereignisse. Tools: Unterhaltungen auflisten, Nachrichten lesen (auch Threads), senden mit Dateien (base64), bearbeiten, löschen, reagieren, Checklisten abhaken, gelesen markieren, suchen, Dateien lesen (Bilder und Audio als Medien, Text als Text), Profil, DM öffnen, Raum oder Gruppe anlegen, Mitglieder hinzufügen, Status, Erinnerungen. Das Token entsteht unter Einstellungen → Geräte → KI-Zugänge (`auth_token.kind = 'mcp'`, ein Jahr gültig, nur einmal angezeigt, nicht für Gäste) und gilt als `Authorization: Bearer` auch für `/api/files` und `/api/upload`. Die Route nimmt nur Bearer-Tokens, kein Sitzungs-Cookie. Ein neues Passwort, „Überall abmelden“ durch einen Admin und das Löschen des Kontos beenden die Zugänge. Nicht per MCP: Anrufe und die Admin-Einstellungen.
- **Backlog Web:**
  - Gordi-Anbindung (optional, pro Workspace): Ticket aus einer Nachricht anlegen, Ticket-Links als Karte zeigen, Gordi-Mails und Ticket-Ereignisse in einen Raum leiten.
