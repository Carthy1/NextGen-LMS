# LIMS - Laboratory Information Management System

Standalone LIMS for a diagnostic laboratory: patients → investigations → specimens → results → verification → reports → billing → inventory → analytics. One central host with one database serves the reception PC and the laboratory PCs over the LAN; no internet is required.

* Design documents: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (architecture, ERD, permission matrix, workflows, API, milestones) · schema: [server/db/schema.sql](server/db/schema.sql)
* Rollout, UAT, training, backups, HTTPS: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)

## Equipment, PACS and imaging
Admins register analysers, imaging machines and a PACS (Orthanc-compatible REST API) under **Equipment**, test connections and review the connection log. **Imaging** holds imaging orders: each gets an accession number to enter at the scanner; "Check PACS" finds the study by accession number, verifies the PACS patient ID equals the patient number (a mismatch is refused), links it and opens the viewer. Radiology reports are versioned with a reason for each amendment. **Analysers (HL7 over MLLP):** the system listens on a port per analyser; the analyser connects and sends ORU^R01 results. Matched by specimen number, mapped by result code, units checked (a mismatch is held), saved as DRAFT results marked "imported from analyser" - never submitted or approved automatically. Everything received, including unmatched or held messages, is kept in Equipment > Analyser messages and can be re-processed. Not built: ASTM and serial (RS-232) analysers, sending orders to analysers (host query), DICOM modality-worklist server and C-ECHO - these need the real machine models.

## Quick start (evaluation, 2 minutes)

```
npm install
npm start                       # prints the URL and a one-time administrator password
```
Open the printed address (e.g. `http://localhost:3000`), sign in as `admin`, choose a new password.
Optional realistic sample data and one demo account per role (all through the real API):

```
set LIMS_ADMIN_PASSWORD=<the admin password you chose>
npm run seed:demo
```
Demo users `manager, reception, sci1, sci2, reviewer, reviewer2, cashier, stock, mgmt` have password `Demo-Pass-2026!`. **Do not run the demo seed on a production system.**

## Stack and structure

| Layer | Implementation |
|---|---|
| Frontend | Static SPA, no build step, no CDN (works offline): `public/` |
| Backend | Node.js + Express REST API, WebSocket live events: `server/routes`, `server/app.js` |
| Rules/domain | `server/lib` (workflow, clinical flagging/ranges, billing, inventory, numbering, audit) |
| Database | PostgreSQL via `pg` (`DATABASE_URL`) **or** embedded PostgreSQL (PGlite) in `data/` - same SQL |
| Auth | scrypt passwords, server-side sessions, RBAC from DB (`role_permissions`) |
| Reporting | PDFKit PDFs (reports, invoices, receipts, analytics), CSV export |
| Files | `storage/` (logo, backups) |
| Integrations | `server/services/integrations.js` (offline-first delivery queue) |

## Tests

```
npm test                                                     # embedded engine (no setup)
set TEST_PG_ADMIN_URL=postgres://user:pw@127.0.0.1:5432/postgres && npm test   # real PostgreSQL
```
44 automated tests (plus `npm run test:ui`, a headless-browser smoke test for every role): unit (ranges, flags, passwords), end-to-end clinical workflow, the three workflow models, amendments and history, specimen rejection, referral to approved laboratories, the approved-labs register, permission matrix, authentication/lockout/CSRF/SQL-injection, secure report delivery, WebSocket live updates, billing and refunds, inventory FEFO and alerts, analytics (all 12 reports + exports), concurrency (two workstations acting on the same record, parallel numbering), database invariants and constraints, backup → verify → restore, disaster recovery onto an empty database.

## Honest limitations

* **Email** is sent through an SMTP server you configure in Settings. It is tested against a stand-in mail server only; with no server reachable, messages wait in a queue and are retried every minute. Print, PDF and expiring secure links never depend on it.
* **Barcodes** are Code 39 rendered in the browser; verified structurally, not yet read by a physical scanner/printer.
* **No test, price or reference range is pre-loaded.** Your laboratory must enter and clinically validate them.
* **Backups** are logical (JSON) and verified by test-restore; for very large databases also schedule `pg_dump`.
* **No analyser/HL7 integration:** results are typed in.
* Phase 7 (installing on the real PCs, UAT with staff, training, parallel run) needs people and hardware - see the deployment guide.
* Tested on PostgreSQL 19 and the embedded engine only; the LAN address was not tried from a second machine.
* Not legal advice: Ghana Data Protection Act compliance also needs organisational measures (deployment guide, section 9).
