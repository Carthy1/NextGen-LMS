# LIMS — System Design

Standalone Laboratory Information Management System for a diagnostic laboratory (not an HMS).
Initial deployment: 1 reception PC + 2 lab PCs + 1 central host, LAN only.

## 1. Architecture

```
 Reception PC        Lab PC 1         Lab PC 2          (browsers, any OS)
      \                 |                /
       \________ HTTPS/HTTP + WebSocket (LAN, no internet) ________/
                          |
              ┌───────────▼───────────────┐   CENTRAL HOST
              │  Node.js application      │
              │  ├─ Frontend (static SPA) │   public/
              │  ├─ REST API (Express)    │   server/routes
              │  ├─ Auth & RBAC           │   server/lib/auth.js, perm.js
              │  ├─ Domain services       │   server/lib/*.js (workflow, billing, inventory, clinical)
              │  ├─ Reporting (PDF/CSV)   │   server/services/pdf.js, routes/analytics.js
              │  ├─ File storage          │   storage/ (logo, generated files, backups)
              │  ├─ Integration services  │   server/services/integrations.js (delivery queue)
              │  └─ Live events (WS)      │   server/lib/events.js
              └───────────┬───────────────┘
                          │ SQL (pg driver / PGlite)
              ┌───────────▼───────────────┐
              │ PostgreSQL (single DB)    │  scheduled backups → storage/backups
              └───────────────────────────┘
```

* **One database, one app host.** Workstations hold no data; they only run a browser.
* **Database engine.** `DATABASE_URL` set → PostgreSQL server (production). Unset → embedded PostgreSQL (PGlite) stored in `data/pgdata` (evaluation, small single-host installs, automated tests). Same SQL either way (`server/db/index.js`).
* **Concurrency.** Every mutable clinical row has a `rev`/`version` column; updates use `WHERE rev = $expected` and answer `409` on conflict. Numbering uses an atomic counter table. Multi-row actions run in transactions.
* **Live updates.** Server pushes PHI-free events (`{type, entity, id}`) over WebSocket after commit; clients re-fetch the visible view.
* **Offline.** No CDN, no external calls. All assets are local. Email delivery is queued and only attempted when an SMTP integration is configured.
* **Security.** scrypt password hashing, random session tokens (stored as SHA-256), HttpOnly+SameSite=Strict cookies, idle + absolute session expiry, account lockout, parameterised SQL only, Helmet headers, CSRF guard (JSON/`X-Requested-With` required for mutations), audit log for every write and every patient-record read, TLS via `HTTPS_KEY`/`HTTPS_CERT` (or a LAN reverse proxy such as Caddy).
* **Maintainability.** Routes are thin; rules live in `server/lib`. Configuration (prices, ranges, workflow, delivery, stock linkage) is in the database, never in code.

## 2. Module map

| # | Module | Tables | Routes |
|---|--------|--------|--------|
| 1 | Patients | patients, corporate_clients | `/api/patients`, `/api/corporates` |
| 2 | Investigations | categories, tests, test_parameters, reference_ranges, packages, package_tests, corporate_prices, requests, request_items | `/api/catalogue`, `/api/requests` |
| 3 | Specimens | specimens, specimen_events | `/api/specimens` |
| 4 | Results | result_sets, result_values | `/api/results` |
| 5 | Reports | reports, report_deliveries | `/api/reports` |
| 6 | Finance | invoices, invoice_lines, invoice_adjustments, payments | `/api/billing` |
| 7 | Inventory | suppliers, inv_items, inv_batches, inv_transactions, test_consumption, purchase_orders, po_lines | `/api/inventory` |
| 8 | Analytics | (read-only over all) | `/api/analytics` |
| – | Platform | users, roles, role_permissions, sessions, settings, audit_log, counters, backups | `/api/auth`, `/api/users`, `/api/settings`, `/api/admin` |

## 3. Entity-relationship diagram

```mermaid
erDiagram
  roles ||--o{ users : has
  roles ||--o{ role_permissions : grants
  users ||--o{ sessions : opens
  corporate_clients ||--o{ patients : covers
  patients ||--o{ requests : makes
  requests ||--o{ request_items : contains
  requests ||--o{ specimens : "needs"
  requests ||--|| invoices : billed_by
  tests }o--|| categories : in
  tests ||--o{ test_parameters : measures
  test_parameters ||--o{ reference_ranges : interpreted_by
  packages ||--o{ package_tests : bundles
  tests ||--o{ package_tests : in
  tests ||--o{ request_items : ordered_as
  specimens ||--o{ request_items : used_by
  specimens ||--o{ specimen_events : history
  request_items ||--o{ result_sets : versions
  result_sets ||--o{ result_values : holds
  requests ||--o{ reports : reported_in
  reports ||--o{ report_deliveries : delivered
  invoices ||--o{ invoice_lines : lists
  invoices ||--o{ invoice_adjustments : adjusted_by
  invoices ||--o{ payments : settled_by
  inv_items ||--o{ inv_batches : stocked_as
  inv_items ||--o{ inv_transactions : moves
  tests ||--o{ test_consumption : consumes
  inv_items ||--o{ test_consumption : consumed
  suppliers ||--o{ purchase_orders : supplies
  purchase_orders ||--o{ po_lines : lists
```

The authoritative schema is [`server/db/schema.sql`](../server/db/schema.sql).

### Key integrity decisions
* **Result history is never overwritten.** `result_sets` are versioned per request item (`draft → submitted → approved`, `returned`, `superseded`). An amendment creates version N+1 with a mandatory reason; the old approved version stays released until the new one is approved, then becomes `superseded`. Reports are versioned the same way.
* **Reference ranges are data** (`reference_ranges`: sex, age band in days, low/high or text). The applicable range and unit are *snapshotted* into `result_values` when saved so old reports never change.
* **Money is `NUMERIC(12,2)`**; invoice totals are recomputed from lines, adjustments and payments by one function.

## 4. Workflow engine (configurable, not hardcoded)

`settings['workflow.mode']` ∈ `single | two | three`, set by users with `workflow.configure`.

| Rule | single | two | three |
|------|:-:|:-:|:-:|
| Collection auto-chains receive+accept | yes | no | no |
| Approver may be the result enterer | yes | **no** | **no** |
| Result enterer may be the specimen collector | yes | yes | **no** |
| Approver may be the specimen collector | yes | yes | **no** |

Permissions still apply in every mode (a user needs `results.approve` to approve). Enforcement: `server/lib/workflow.js`.

## 5. Permission matrix (defaults; fully editable in *Users & Permissions*)

| Permission | SuperAdmin | LabMgr | Recept. | Scientist | Reviewer | Cashier | InvOfficer | Mgmt |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| users.manage / roles.manage / settings.manage / backup.manage | ● | | | | | | | |
| audit.view, system.health | ● | ● | | | | | | ● |
| workflow.configure | | ● | | | | | | |
| patients.view | | ● | ● | ● | ● | ● | | ● |
| patients.create / update | | | ● | | | | | |
| catalogue.view | | ● | ● | ● | ● | | | ● |
| catalogue.manage / catalogue.price | | ● | | | | | | |
| requests.view | | ● | ● | ● | ● | ● | | ● |
| requests.create | | | ● | | | | | |
| specimens.view | | ● | ● | ● | ● | | | ● |
| specimens.collect / receive | | | ● | ● | | | | |
| specimens.manage (reject/refer/store/dispose) | | ● | | ● | | | | |
| results.view | | ● | | ● | ● | | | ● |
| results.enter | | | | ● | | | | |
| results.approve / results.amend | | | | | ● | | | |
| results.reassign | | ● | | | | | | |
| reports.view | | ● | ● | ● | ● | ● | | ● |
| reports.generate / reports.deliver | | | ● | | ● | | | |
| billing.view | | ● | ● | | | ● | | ● |
| billing.payment | | | ● | | | ● | | |
| billing.discount / billing.refund | | ● | | | | | | |
| billing.reports | | ● | | | | ● | | ● |
| inventory.view | | ● | | ● | | | ● | ● |
| inventory.manage | | ● | | | | | ● | |
| inventory.consume | | ● | | ● | | | ● | |
| analytics.view / analytics.export | | ● | | | | | | ● |

Note the deliberate separation of duties: Super Administrator holds every permission by default (narrow it in Roles if you prefer); workflow rules such as no self-approval still apply to everyone. Earlier note: Super Administrator administers the system but cannot approve results or take payments unless an administrator explicitly grants that.

## 6. End-to-end workflow

```mermaid
flowchart TD
  A[Search / register patient] -->|duplicate check| B[Select tests & packages]
  B --> C[Request no. + invoice + specimens created atomically]
  C --> D{Payment}
  D -->|deposit / part / full| E[Receipt]
  C --> F[Specimen: awaiting collection]
  F --> G[Collected] --> H[Received] --> I{Accept?}
  I -- reject + reason --> R[Recollect → new specimen]
  I -- accept --> J[Processing / lab queue]
  I -- outsourced --> X[Referred externally → enter external result]
  J --> K[Result entry: draft saved]
  K --> L[Submit for verification]
  L --> M{Reviewer}
  M -- return with reason --> K
  M -- approve (workflow rules) --> N[Approved & released]
  N --> O[Report PDF, versioned]
  N --> P[Optional reagent consumption]
  O --> Q[Print / PDF / email queue / secure link]
  N -. amendment needed .-> K2[New version with reason] --> L
```

## 7. API design (REST/JSON, cookie or Bearer auth, errors `{error, code?, details?}`)

Conventions: `GET` lists accept `q`, `limit`, `offset`; `409` = optimistic-lock or duplicate conflict; `403` = missing permission; `422` = validation.

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/login` · `POST /auth/logout` · `GET /auth/me` · `POST /auth/change-password` |
| Users | `GET/POST /users` · `PUT /users/:id` · `POST /users/:id/reset-password` · `GET /users/roles` · `PUT /users/roles/:id` · `GET /users/permissions` |
| Patients | `GET /patients?q=` · `POST /patients` (`force` to bypass duplicate warning) · `GET /patients/:id` (profile) · `PUT /patients/:id` · `GET/POST /corporates` · `PUT /corporates/:id` |
| Catalogue | `GET/POST /catalogue/tests` · `GET/PUT /catalogue/tests/:id` · `GET/POST /catalogue/categories` · `GET/POST /catalogue/packages` · `PUT /catalogue/packages/:id` · `PUT /catalogue/corporate-prices` |
| Requests | `POST /requests` · `GET /requests` · `GET /requests/:id` |
| Approved labs | `GET/POST /labs` · `PUT /labs/:id` · `POST /labs/import` (CSV rows; admin-managed register; referrals accept only `lab_id` of a current approved lab) |
| Specimens | `GET /specimens` · `POST /specimens/:id/{collect,receive,accept,reject,refer,store,dispose,recollect}` · `GET /specimens/:id` |
| Results | `GET /results/worklist` · `GET /results/items/:id` · `PUT /results/items/:id` (draft) · `POST …/submit` · `POST …/approve` · `POST …/return` · `POST …/amend` · `POST …/assign` |
| Reports | `GET /reports` · `POST /reports/generate/:requestId` · `GET /reports/:id/pdf` · `POST /reports/:id/deliver` · `GET /public/r/:token` |
| Billing | `GET /billing/invoices` · `GET /billing/invoices/:id` · `POST …/payments` · `POST …/discount` · `POST …/refund` · `POST …/adjust` · `GET /billing/receipts/:id/pdf` · `GET /billing/summary` |
| Inventory | `GET/POST /inventory/items` · `PUT /inventory/items/:id` · `GET/POST /inventory/suppliers` · `POST /inventory/receive` · `POST /inventory/adjust` · `POST /inventory/consume` · `GET /inventory/alerts` · `GET /inventory/transactions` · `GET/PUT /inventory/consumption/:testId` · `GET/POST /inventory/purchase-orders` |
| Analytics | `GET /analytics/dashboard` · `GET /analytics/reports` · `GET /analytics/reports/:name?from&to&category&staff&format=json\|csv\|pdf` |
| Admin | `GET/PUT /settings` · `POST /settings/logo` · `GET /admin/health` · `GET/POST /admin/backups` · `POST /admin/backups/:id/verify` · `POST /admin/backups/:id/restore` · `GET /admin/audit` |
| Live | `GET /ws` (WebSocket, session-authenticated) |

## 8. Deployment architecture

* Central host (Windows/Linux, static IP, e.g. `192.168.1.10`): install Node 20+ (and PostgreSQL 15+ for production), run `npm start` as a service (see `docs/DEPLOYMENT.md`), open one TCP port in the firewall, UPS recommended.
* Workstations: browser → `http://192.168.1.10:3000` (or `https://` with a LAN certificate). Kiosk-style shortcuts per role.
* Backups: automatic (default every 6 h, 30 retained) to `storage/backups`, plus copy to external drive/NAS recommended; every backup can be verified by restoring it into a scratch database and comparing row counts.
* Future remote access: put the app behind a VPN (WireGuard/Tailscale) or a TLS reverse proxy; no code change needed.

## 9. Development milestones

| Phase | Scope | Status |
|---|---|---|
| 1 | Schema, auth, users/roles, patients, catalogue | implemented |
| 2 | Requests, specimens, work queues, result entry | implemented |
| 3 | Verification, amendments, reports, PDF | implemented |
| 4 | Billing, payments, receipts, balances | implemented |
| 5 | Inventory, batches, alerts, consumption link | implemented |
| 6 | Analytics, exports, backup/restore, security tests | implemented |
| 7 | Multi-workstation rollout, UAT, training, go-live | procedures in `docs/DEPLOYMENT.md` (cannot be done in code) |
