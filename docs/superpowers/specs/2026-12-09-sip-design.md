# Telefon (SIP) in PieCard – Design

Stand: 2026-12-09 · Design der Oberfläche: Canvas „PieCard – private Team-Chat-App“, Bereich „Telefon (SIP)“
(Phone, PhoneContacts, SettingsPhone, SipIncoming, SipCall, Mobile*; jeweils Dark und Light).

## Warum

Arvid nutzt Linphone nur zum Telefonieren über sein SIP-Konto bei easybell (`pbx.easybell.de`) und um seine
Telefonkontakte zu pflegen. Beides soll in PieCard wandern, damit Linphone wegfallen kann. Telefonanrufe
sollen eigene Klingeltöne bekommen, getrennt von PieCard-Calls.

## Ziele

- Ein SIP-Konto pro Benutzer in den Einstellungen hinterlegen (Anbieter-Vorlage easybell, Server, Benutzer,
  Passwort, Anzeigename, Rufnummer, Transport TLS/UDP/TCP). Status „Angemeldet“ mit „Neu verbinden“ und
  „Testanruf“.
- Eingehende Anrufe klingeln auf allen offenen PieCard-Geräten (Browser, Desktop-App inkl. Linux, Handy-Browser).
  Das erste Annehmen gewinnt, die anderen hören auf.
- Ausgehende Anrufe über eine Wähltastatur, aus dem Verlauf oder aus einem Kontakt.
- Im Gespräch: Stummschalten, Lautsprecher bzw. Gerät, Tastatur (DTMF), Auflegen.
- Anrufverlauf (eingehend, ausgehend, verpasst) mit Badge „verpasst“ am Sidebar-Punkt „Telefon“.
- Telefonkontakte: anlegen, bearbeiten, löschen, mehrere Nummern mit Typ, E-Mail, Firma, Notiz;
  vCard-Import (Export aus Linphone). Nummernabgleich zeigt den Namen bei Anruf und im Verlauf.
- Klingeltöne: eigener Standard-Klingelton für Telefonanrufe (neuer Built-in „Klassik“), Klingelton
  pro Kontakt, „Immer durchklingeln“ pro Kontakt. „Nicht stören“ gilt wahlweise auch für Telefon.
- Verhalten-Schalter wie im Design: „Nicht stören gilt auch für Telefon“, „Anklopfen während eines Anrufs“,
  „Auf allen Geräten klingeln“, „Unbekannte Nummern ohne Ton“.

## Nicht-Ziele (jetzt)

- Push auf das Handy, wenn kein PieCard-Fenster offen ist. Die Architektur lässt es zu (der Server hält die
  Anmeldung), kommt aber mit den Mobil-Apps.
- Weiterleiten, Konferenz mit mehreren externen Nummern, Halten mit Wartemusik, Voicemail in PieCard,
  Fax, SMS, Videotelefonie über SIP.
- Mehrere SIP-Konten pro Benutzer (mehrere Benutzer mit je eigenem Konto gehen), geteilte Firmennummern / Sammelruf mehrerer Benutzer.
- Telefonkontakte mit anderen teilen. Kontakte sind privat pro Benutzer.
- Eigene STUN-/Codec-Einstellungen in der Oberfläche. „Erweitert“ im Design bleibt vorerst weg.

## Anti-Ziele

- PieCard nimmt einen Anruf an, obwohl niemand abgehoben hat. Dann greifen weder easybells Mailbox noch
  Umleitungen, und der Anrufer zahlt für ein Gespräch ins Leere. **Angenommen wird erst, wenn ein Mensch annimmt.**
- Ist kein Gerät online oder lehnen alle ab, muss easybell das merken (besetzt/nicht erreichbar), damit dort
  konfigurierte Mailbox oder Weiterleitung greifen.
- Das SIP-Passwort taucht in keiner Antwort an den Client, in keinem Log und in keinem Audit-Eintrag auf.

## Rahmenbedingungen aus dem Projekt

- Mandantenfähig: jede Inhaltstabelle hat `workspace_id` + RLS-Policy (`lib/schema.ts`), Zugriff über `withTenant`.
- Calls laufen über das selbstgehostete LiveKit (`docker-compose.prod.yml`). Raumname `<workspaceId>.<id>`,
  der Webhook `app/api/livekit/route.ts` findet daran den Mandanten.
- Die Linux-Desktop-App hat in der Webview kein WebRTC; sie tritt Calls über das LiveKit-Rust-SDK bei
  (`NativeCall.tsx`, `apps/desktop/src-tauri/src/call.rs`). Deshalb kein SIP.js im Client.
- PieCard-Calls sind Ende-zu-Ende-verschlüsselt (`call.e2eeKey`). Ein SIP-Teilnehmer kann das nicht.
  **Telefonräume laufen ohne E2EE**; die Oberfläche zeigt dort kein Schloss, sondern „TLS“ zur Gegenstelle,
  falls der Transport TLS ist.
- Klingeltöne und „Nicht stören“: `lib/sounds.ts` (pur, getestet), Töne in `components/tones.ts`,
  eigene Töne in Tabelle `ringtone`.
- Deployment: Coolify, Docker Compose. Neue Ports müssen in der Firewall geöffnet werden.

## Ansätze

| | Weg | Bewertung |
|---|---|---|
| A | Asterisk meldet sich bei easybell an, Clients sprechen per SIP.js/WebRTC mit Asterisk | scheitert an der Linux-Desktop-App (kein WebRTC in WebKitGTK) |
| B | Nur LiveKit SIP | LiveKit registriert sich nicht beim Anbieter; eingehend bräuchte es einen Trunk mit fester Zieladresse |
| C | Nativer SIP-Stack in der Desktop-App | nur Desktop, kein Browser/Handy |
| **A′** | **Asterisk registriert sich bei easybell, LiveKit SIP verbindet die Gespräche in LiveKit-Räume** | **gewählt** |

Gewählt hat Arvid A′: Jeder Telefonanruf wird ein LiveKit-Raum. Browser, Handy-Browser und Linux-Desktop
nutzen den vorhandenen Call-Code. Kosten: zwei zusätzliche Container und eine Stufe mehr Latenz.

## Architektur

```
easybell ──SIP/RTP──► Asterisk ──SIP/RTP (intern)──► livekit-sip ──► LiveKit-Raum ◄── PieCard-Clients
                        ▲   │                                          ▲
            AMI (Befehle)│   │HTTP (Ereignisse, CURL im Dialplan)      │ Webhook
                        │   ▼                                          │
                      web (Next.js) ───────── LiveKit Server-API ──────┘
```

Telefon ist für alle Installationen gedacht, auch für Selbsthoster (Entscheidung Arvid), aber **abschaltbar
und standardmäßig aus**:

- Die beiden Dienste hängen in allen Compose-Dateien (`docker-compose.yml`, `docker-compose.prod.yml`,
  `docker-compose.selfhost.yml`) am Compose-Profil `phone`. Ohne Profil laufen sie nicht, und PieCard zeigt
  keinen Punkt „Telefon“ (Schalter `PHONE_ENABLED=1` in `web`, gesetzt zusammen mit dem Profil).
- `install.sh` fragt, ob Telefon gewünscht ist, setzt dann `COMPOSE_PROFILES=phone`, `PHONE_ENABLED=1`, erzeugt
  `SIP_SECRET`, `SIP_HOOK_SECRET` und das AMI-Passwort und nennt die zu öffnenden Ports (RTP-Bereich von
  Asterisk). Watchtower aktualisiert die neuen Container nur, wenn sie laufen.
- Admins können Telefon pro Workspace ausschalten (`workspace.phone`, Standard an, wenn installiert), damit
  in einer Installation mit mehreren Mandanten nicht jeder Benutzer automatisch Telefonie bekommt.
- Asterisk trägt beliebig viele Konten, auch mehrere beim selben Anbieter: ein Endpoint pro Konto, das
  eingehende Konto wird über die Registrierung (Contact-User = Konto-ID) erkannt, nicht über die IP.

Neue Dienste:

- `asterisk`: offizielles bzw. gepflegtes Asterisk-Image mit PJSIP. Öffentlich: SIP-Port (5061/TLS, 5060
  UDP/TCP) nur ausgehend nötig, da Asterisk sich selbst registriert; RTP-Bereich (Vorschlag 10000–10100/udp)
  muss offen sein. Konfiguration aus einem Volume, das `web` beschreibt.
- `livekit-sip`: `livekit/sip`, nutzt die vorhandene Redis-Instanz und den LiveKit-API-Key. Dafür muss auch
  der LiveKit-Server Redis bekommen (`redis:` in `LIVEKIT_CONFIG`), heute läuft er ohne. Nur intern
  erreichbar (SIP von Asterisk), eigener RTP-Bereich intern.

### Konfiguration von Asterisk

- `web` schreibt pro SIP-Konto eine Datei `pjsip.d/<accountId>.conf` (Endpoint, Auth, AOR, Registration) in
  ein geteiltes Volume und lädt per AMI `PJSIPReload` bzw. `module reload res_pjsip.so` neu.
  Entfernt ein Benutzer sein Konto, wird die Datei gelöscht und neu geladen.
- Das Passwort liegt in der DB verschlüsselt (AES-GCM, Schlüssel aus `SIP_SECRET` in der Umgebung) und im
  Klartext nur in dieser Datei, weil Asterisk es so braucht. Das Volume ist nur `web` und `asterisk` gemountet.
- Beim Start von `web` werden alle Konto-Dateien aus der DB neu geschrieben (Asterisk-Volume ist damit
  ersetzbar).
- Endpoint-Name = `<accountId>`; die Datei enthält Workspace und Benutzer als Kanalvariablen, damit der
  Dialplan sie an `web` weitergeben kann, ohne dass Asterisk die DB kennt.
- Anmeldestatus: `web` fragt per AMI `PJSIPShowRegistrationsOutbound` ab (beim Öffnen der Einstellungen und
  per Testknopf). Kein Dauer-Listener.

### Eingehender Anruf

1. easybell schickt INVITE an Asterisk (registrierter Kontakt). Dialplan `from-provider`:
   `Ringing()` (180 an easybell, Anrufer hört Freizeichen), dann `CURL` an
   `http://web:3000/api/sip/incoming` mit Konto-ID, Anrufernummer, Asterisk-Kanalname und einem gemeinsamen
   Geheimnis (`SIP_HOOK_SECRET`).
2. `web` legt einen Datensatz `phone_call` (Richtung eingehend, Status klingelt) an, erzeugt den LiveKit-Raum
   `<workspaceId>.<phoneCallId>` ohne E2EE, sucht den Kontakt zur Nummer und schickt per Redis an alle Geräte
   des Benutzers ein Ereignis `phoneRing` (Anruf-ID, Nummer, Kontaktname, Klingelton-Entscheidung kommt aus
   dem Client wie bei `ring`).
   Antwort an Asterisk: `ring` oder sofort `busy`, wenn kein Gerät des Benutzers verbunden ist. Presence lebt
   heute nur im Speicher von `apps/realtime/server.ts`; der Realtime-Server bekommt dafür einen internen
   Endpunkt (`GET /online?w=&u=` mit `REALTIME_SECRET`), den `web` abfragt. (Entscheidung beim Design-Review.)
3. Asterisk wartet klingelnd (`Wait` in Schleife, max. 45 s wie `RING_MS`).
4. Annehmen auf einem Gerät → Server-Action `answerPhone(id)`: setzt Status, sendet `phoneRingStop` an die
   anderen Geräte, schickt per AMI `Redirect` den Asterisk-Kanal in den Kontext `to-livekit`. Dieser wählt
   `sip:<workspaceId>.<phoneCallId>@livekit-sip`. Eine Dispatch-Regel „Callee“ (ohne Präfix) legt den
   Teilnehmer in genau diesen Raum. Erst jetzt nimmt Asterisk den Anruf bei easybell an.
   Das Gerät tritt dem Raum mit einem normalen `roomToken` bei (Browser: LiveKit JS, Linux: NativeCall).
5. Ablehnen auf einem Gerät → nur dort Ruhe. Haben alle Geräte abgelehnt oder läuft die Zeit ab → AMI
   `Hangup` mit Ursache „besetzt“ (17) bzw. „keine Antwort“ (19), damit easybells Umleitung greift.
   Eintrag als verpasst.
6. Klingelt PieCard bewusst nicht („Nicht stören“ gilt für Telefon, unbekannte Nummer ohne Ton, Anklopfen
   aus während eines Calls): Der Anruf erscheint still auf den Geräten und im Verlauf, Asterisk wartet die
   45 s ab und legt dann mit „keine Antwort“ (19) auf (Entscheidung Arvid). Annehmen bleibt bis dahin möglich.
   Die Klingel-Entscheidung bleibt damit im Client (`lib/sounds.ts`), der Server sagt nur bei „kein Gerät
   online“ sofort „besetzt“.
7. Auflegt der Anrufer vor dem Annehmen → Dialplan-`h`-Extension meldet per `CURL` „beendet“; `web` stoppt
   das Klingeln und markiert verpasst.

Die Bedingung „angenommen wird erst, wenn ein Mensch annimmt“ ist damit erfüllt, ohne dass LiveKit SIP
eingehend etwas zurückhalten muss.

### Ausgehender Anruf

1. Server-Action `dialPhone(number)` normalisiert die Nummer (deutsche Vorwahl als Standard), legt
   `phone_call` (ausgehend) und den Raum an und gibt dem Client das Token.
2. Der Client tritt bei, `web` ruft `SipClient.createSipParticipant` auf (Outbound-Trunk = Asterisk,
   Ziel = Nummer, Header `X-PC-Account: <accountId>`, `ringingTimeout` 45 s, `playDialtone`).
3. Asterisk-Kontext `from-livekit` wählt `PJSIP/<nummer>@<accountId>` mit Anzeigename/Rufnummer des Kontos
   (oder unterdrückt, wenn so gewählt).
4. Status klingelt/verbunden/beendet kommt über die SIP-Attribute des Teilnehmers (`sip.callStatus`) im Raum
   und über den Webhook.

### Ende und Verlauf

- Auflegen in PieCard → Raum löschen (`deleteRoom`). LiveKit SIP legt auf, Asterisk legt bei easybell auf.
- Auflegen der Gegenseite → SIP-Teilnehmer verlässt den Raum → Webhook → Raum löschen, `phone_call` beendet.
- Der Webhook unterscheidet über eine Tabellenabfrage, ob der Raum ein `call` oder ein `phone_call` ist
  (gleiches Namensschema).
- Verlauf: `phone_call`-Zeilen. Dauer = angenommen bis beendet. „Verpasst“-Zähler = verpasste seit
  `phone_seen_at` am Benutzer; Öffnen von „Telefon“ setzt ihn zurück.

### DTMF

Tastatur im Gespräch sendet über `localParticipant.publishDtmf` (LiveKit JS); für die Linux-App braucht
`call.rs` einen entsprechenden Befehl (Rust-SDK `publish_dtmf`).

## Datenmodell (neu)

- `sip_account`: id, workspace, user (eindeutig), provider (`easybell` | `custom`), server, username,
  password (verschlüsselt), displayName, number, transport (`tls`|`udp`|`tcp`), outgoingClir (bool),
  createdAt. RLS wie alle.
- `phone_contact`: id, workspace, user, name, company, role, email, note, tone (nullable), ringThrough (bool),
  numbers jsonb `[{ number (E.164), label }]`, createdAt. Index für die Nummernsuche (z. B. GIN auf
  `numbers` oder eigene Tabelle `phone_number` – Entscheidung beim Bauen).
- `phone_call`: id, workspace, user, direction, remote (E.164), contactId (nullable), status
  (`ringing` | `answered` | `missed` | `declined` | `failed` | `ended`), startedAt, answeredAt, endedAt,
  asteriskChannel (nur eingehend, solange es klingelt).
- `user.phoneSeenAt` für den Verpasst-Zähler.
- `Sounds` bekommt: `phoneTone` (Standard `klassik`), `phoneDnd` (bool, Standard true),
  `phoneWaiting` (Anklopfen), `phoneAllDevices` (Standard true), `phoneUnknownSilent`.
  `BUILTIN` bekommt `klassik` (synthetisiert in `tones.ts` wie die anderen).
- Klingelton-Entscheidung für Telefon als neue pure Funktion neben `pickTone`/`shouldRing` in `lib/sounds.ts`:
  Kontakt-Ton → `phoneTone`; klingeln, wenn nicht DND, oder `phoneDnd` aus, oder Kontakt `ringThrough`,
  oder „zweimal in 3 Minuten“. Unbekannte Nummer + `phoneUnknownSilent` → nur anzeigen.

## Oberfläche

Wie im Canvas. Kurz:

- Sidebar: Punkt „Telefon“ unter „Calls“ mit Verpasst-Badge (nur wenn ein SIP-Konto existiert).
- `/phone`: Verlauf (Alle/Verpasst) links, Wähltastatur rechts mit Live-Treffer aus den Kontakten.
- `/phone/contacts`: Liste mit Suche und Buchstabengruppen, Detail rechts (Nummern, Klingelton,
  Immer durchklingeln, Notiz), „Neuer Kontakt“, „Import“ (vCard, auch mehrere in einer Datei).
- `/settings/phone`: Konto, Status, Klingelton-Raster für Telefon, Verhalten-Schalter.
- Eingehender Anruf: eigenes Pop-up wie `IncomingCall`, blauer Akzent statt grün, Name/Nummer/Firma,
  Annehmen/Ablehnen, „Ablehnen und erinnern“ (15 Min / nach dem Call / heute Abend → vorhandene Erinnerungen).
  Desktop: dieselbe Eck-Pop-up-Mechanik wie 1.0.8 (`/ring`).
- Gespräch: eigene Ansicht (Design SipCall) statt der Gruppen-Call-Ansicht: Name, Nummer, Dauer,
  Stumm, Tastatur, Lautsprecher/Gerät, Auflegen.
- Mobil: dieselben Seiten responsiv nach den Mobile-Artboards.

## Sicherheit

- `/api/sip/incoming` und `/api/sip/ended` nur aus dem internen Netz und mit `SIP_HOOK_SECRET`.
- AMI nur im internen Docker-Netz, eigenes Passwort (`SERVICE_PASSWORD_AMI`).
- livekit-sip Inbound-Trunk akzeptiert nur die interne Asterisk-Adresse.
- Asterisk nimmt von außen keine INVITEs ohne Registrierung an (kein anonymer Kontext, `allowguest` aus),
  sonst wird das Konto für Fremdanrufe missbraucht. Ausgehend wählt nur `from-livekit`, und das nur für
  Kanäle von livekit-sip.
- Nur der Besitzer eines `phone_call` bekommt ein Token für dessen Raum.
- Schutz gegen Gebührenbetrug, weil Selbsthoster mitmachen:
  - Ausgehende Wahl nur über `createSipParticipant` aus `web`, nach Prüfung von Benutzer und Konto; der
    Header `X-PC-Account` wird in Asterisk gegen die Kanalquelle (livekit-sip) geprüft.
  - Sperre für teure Ziele als Standard (Sonderrufnummern 0900/0137/118xx und internationale Premium-Vorwahlen),
    abschaltbar pro Konto.
  - Ratenbegrenzung: höchstens 10 ausgehende Anrufe pro Benutzer und Minute, gleichzeitig höchstens 2.
  - Fail2ban-ähnlicher Schutz ist nicht nötig, solange Asterisk keine Anmeldungen von außen annimmt
    (keine eingehende Registrierung, `allowguest` aus, nur registrierte Provider-Kontakte).

## Risiken / vorab zu prüfen (Spike)

1. easybell: Registrierung mit TLS, Codecs (G.711/G.722), ob ein `Hangup` mit Ursache 17 dort die Umleitung
   auslöst. Mit Arvids Konto testen.
2. LiveKit SIP Dispatch-Regel „Callee“ mit Raumname `<uuid>.<uuid>` im SIP-User-Teil.
3. Rust-SDK: `call.rs` schaltet E2EE heute immer ein (`E2eeOptions`, `set_enabled(true)`); für Telefonräume
   braucht `call_join` einen Schalter ohne Verschlüsselung. Dazu DTMF senden.
4. NAT: Asterisk hinter Docker mit `external_media_address` und festem RTP-Bereich.

Vorgehen: zuerst ein Spike über 1, 2 und 4 mit Arvids Konto (Entscheidung beim Design-Review). Scheitert 1
(easybell löst nach Auflegen mit Ursache 17/19 keine Umleitung aus), wird das Konzept „Annahme erst durch
einen Menschen“ neu bewertet, bevor weiter gebaut wird. Scheitert nur 3, kommt Telefon zuerst ohne die
Linux-App; dort zeigt der Punkt „Telefon“ dann „im Browser öffnen“.

### Ergebnis des Spikes (2026-12-10, Arvids easybell-Konto)

- 1 bestanden: TLS-Registrierung bei `pbx.easybell.de:5061`. Realm und Domain sind `sip.easybell.de`, nicht der
  Server: `from_domain`/`client_uri` brauchen also ein eigenes Feld „Domain“ im Konto-Formular (optional, Standard
  = Server). easybell bietet über TLS nur SRTP an (`RTP/SAVP`): TLS-Konten brauchen `media_encryption=sdes`.
  Codec G.722 durchgehend.
- Umleitung bestanden: `Hangup(19)` nach 45 s (480) und `Hangup(17)` (486, sofort) lösen beide die
  easybell-Umleitung aus.
- 2 bestanden: Callee-Regel bringt den Anrufer in genau den Raum `<uuid>.<uuid>`; Ton in beide Richtungen.
  Ausgehend über `piecard-out` mit `X-PC-Account`: richtige Nummer beim Gegenüber, Ton in beide Richtungen.
- Gefundene Fehler (behoben): ausgehender LiveKit-Trunk braucht eine Nummernliste (`['*']`); in Dev muss LiveKit
  auch auf `172.17.0.1` lauschen; `[from-livekit]` setzt die Rufnummer aus dem Konto, weil livekit-sip `*` sendet.
- Rufnummernunterdrückung (2026-12-10 geprüft): easybell Cloud PBX ignoriert jede Signalisierung. Getestet:
  Präfix `*31#` und `31` (beide 404), PAI-Display „Anonymous“ + `Privacy: id` (Nummer sichtbar),
  From „Anonymous“ <CPBX-…> + PAI ohne Nummer + `Privacy: id` (Nummer sichtbar). Ein anonymer From-User
  wird mit 403 abgelehnt. Folge: bei easybell kein CLIR-Schalter, sondern ein Hinweis auf die Einstellung
  pro Endgerät im Kundenportal („Externe Rufnummernanzeige: Rufnummer unterdrückt“); `clir` wird für
  easybell immer als false gespeichert.
- 3 (Linux-App) noch nicht geprüft: braucht den CI-Build aus Task 10.

## Weitere Entscheidungen beim Design-Review

- „Ablehnen und erinnern“: `reminder.messageId` wird nullable, dazu `phoneCallId` (nullable, genau eins von
  beiden gesetzt). Die Erinnerung zeigt „Zurückrufen: Name/Nummer“ mit Knopf zum Wählen. „Nach dem Call“
  feuert im Client, sobald mein laufender Call oder Telefonanruf endet (Erinnerungen laufen ohnehin im Client).
- „Auf allen Geräten klingeln“ aus: es klingelt das zuletzt aktive Gerät (letzte Aktivität am Socket im
  Realtime-Server).

## Dem Builder überlassen

- Genaue Dialplan-Syntax, Asterisk-Image, Port-Bereiche.
- Ob `numbers` als jsonb oder eigene Tabelle.
- vCard-Parser (klein selbst geschrieben genügt: FN, N, ORG, TITLE, TEL, EMAIL, NOTE; vCard 3 und 4).
- Komponentenschnitt der neuen Seiten; Wiederverwendung von `IncomingCall`/`CallRoom` wo es passt.
- Nummernformat-Normalisierung (E.164 mit Standardland DE, ohne neue Bibliothek, solange es reicht).
