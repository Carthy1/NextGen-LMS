# Deployment, acceptance testing and go-live (Phase 7)

Target: **1 central host + 1 reception PC + 2 laboratory PCs** on one LAN, no internet needed.

```
 [Router / switch, wired Ethernet preferred]
   ├─ Central host   192.168.1.10   Node.js app + database + backups   (UPS!)
   ├─ Reception PC   192.168.1.11   browser only
   ├─ Lab PC 1       192.168.1.12   browser only
   └─ Lab PC 2       192.168.1.13   browser only
```
The central host may also be used as a workstation, but a dedicated machine is more reliable.

## 1. Prepare the central host
1. Give it a **fixed IP** (router DHCP reservation or static) and a name, e.g. `lims`.
2. Install **Node.js 20+ (LTS)** from the installer (one-time; keep the installer on a USB stick for the offline PC).
3. Copy the project folder to e.g. `C:\lims`, then run `npm install --omit=dev` (once, with internet, or copy `node_modules` from another PC).
4. **Choose the database**
   * *Small lab, simplest:* leave `DATABASE_URL` empty. The embedded PostgreSQL engine stores data in `C:\lims\data`.
   * *Recommended for production / growth:* install **PostgreSQL 15+**, then:
     ```sql
     CREATE ROLE lims_app LOGIN PASSWORD 'a-long-random-password';
     CREATE DATABASE lims OWNER lims_app;
     ```
     and set `DATABASE_URL=postgres://lims_app:…@127.0.0.1:5432/lims` in `C:\lims\.env`. Tables are created automatically on first start. Keep PostgreSQL listening on `127.0.0.1` only. Also schedule `pg_dump` nightly as a second, independent backup.
5. Copy `.env.example` to `.env` and edit. Set `LIMS_ADMIN_PASSWORD` or note the one-time password printed at first start.
6. **Encrypt traffic (do this before real patient data):**
   ```
   openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 825 -subj "/CN=lims.local" -addext "subjectAltName=DNS:lims.local,IP:192.168.1.10"
   ```
   Put the two files in `C:\lims\tls`, set `HTTPS_KEY`, `HTTPS_CERT`, `SECURE_COOKIES=1` in `.env`, and install `cert.pem` as a *Trusted Root* certificate on each workstation (so browsers do not warn). Alternative: a LAN reverse proxy such as Caddy.
7. **Run automatically at boot:** open PowerShell *as Administrator* in `C:\lims` and run `powershell -ExecutionPolicy Bypass -File scripts\install-service.ps1` (creates a startup task + opens TCP 3000 on private networks). For a quick trial use `start-lims.bat`.
8. Put the host on a **UPS** and set Windows power settings to never sleep.

## 2. Configure the system (first sign-in as `admin`)
1. Sign in, set your own password.
2. **Users & Permissions → Roles**: review each role's permissions for your policy. The Super Administrator role holds every permission by default; consider narrowing it, and use personal accounts for clinical work.
3. **Users**: create one account per person (never share logins). Suggested start: 1 laboratory manager, 1+ receptionist, 2 scientists, 1–2 reviewers/approvers, cashier(s), inventory officer, management (read-only).
4. **Settings**: laboratory name/address/phone/logo (appear on reports and receipts), currency, payment methods, delivery methods, report footer, rejection reasons, backup schedule.
5. **Settings → Workflow** (Laboratory Manager): pick *single*, *two* or *three*-person workflow to match your staffing. It can be changed later.
6. **Investigations → Test catalogue**: enter your tests, prices, specimen types, turnaround times, result parameters, units, critical limits and **reference intervals (by sex and age)**. Create packages and corporate clients/prices. *Nothing is pre-loaded: validate every reference range with your laboratory director before use.*
7. **Inventory**: add items, suppliers, opening stock (with lot and expiry). Optionally link tests to reagent use (Inventory → Test linkage) and switch on automatic deduction in Settings.

## 3. Workstations
On each PC open `https://lims:3000` (or `http://192.168.1.10:3000`) in Edge/Chrome. Create a desktop shortcut / pin it as an app. Nothing else is installed. Label printers: browser print dialog (specimen labels use Code 39 barcodes; any USB barcode scanner that types like a keyboard works in *Specimens → Scan barcode*). Printing PDFs: any printer.

## 4. Backups and recovery drill
* Automatic backup every `backup.interval_hours` (default 6 h), last `backup.retain` (default 30) kept in `storage\backups`.
* **Copy `storage\backups` to an external drive or NAS at least daily** (a scheduled `robocopy` works). A backup on the same disk is not a disaster plan.
* In **Backup & Recovery** press *Verify*: the file is restored into a scratch database and every table's row count is compared. Do this weekly and after upgrades. The health page warns when no backup/verification is recent.
* **Restore drill (do once before go-live):** create a backup → enter a test patient → Restore the backup → confirm the test patient is gone and everything else is intact. A safety backup is taken automatically before any restore.
* **Rebuilding a dead host:** install Node, copy the project and `.env`, copy your latest backup file from the external drive, stop the app if it is running, then run `node scripts/restore.js D:/backups/lims-20261208-manual.json.gz` (add `--force` only if you intend to replace existing data), and start the app. Users sign in with the accounts that existed at backup time.

## 5. User acceptance testing (UAT) checklist
Run with real staff, on a **copy** of the system with test patients, then wipe or restore a clean backup before go-live.

| # | Scenario | Pass when |
|---|----------|-----------|
| 1 | Register a patient; try registering them again | Duplicate warning appears |
| 2 | Create a request with tests + a package + deposit | Invoice, specimens, barcode labels, receipt produced; total correct |
| 3 | Collect, receive, accept specimens at the two lab PCs at the same time | Both screens update live; no double-action |
| 4 | Reject a specimen, recollect | Reason recorded; new specimen number; patient not double-billed |
| 5 | Enter results incl. an abnormal and a critical value | Flags correct vs your reference ranges; critical banner shows |
| 6 | Submit, return for correction, resubmit, approve | History shows every step and user |
| 7 | Try to approve your own result (two/three-person mode) | Refused |
| 8 | Print/PDF the report; compare to your paper report format | Branding, units, ranges, approver and time correct |
| 9 | Amend an approved result | Reason required; old version kept; new report version marked AMENDED |
| 10 | Part-pay, discount (manager), refund (manager), cashier closing report | Balances and cashier totals agree with the cash drawer |
| 11 | Receive stock, consume, near-expiry / low-stock alerts | Alerts appear; FEFO lot used first |
| 12 | Unplug the LAN cable on a lab PC for 1 min and reconnect | Banner shows "Reconnecting…", then "Live"; no data lost |
| 13 | Reboot the central host | App restarts by itself; users sign in again; data intact |
| 14 | Pull the internet connection (if any) | Everything still works |
| 15 | Backup → verify → restore drill (section 4) | Succeeds |
| 16 | Each role signs in | Sees only the menu items and actions allowed by policy |

## 6. Staff training outline (about 3 × 90 min)
1. **Everyone:** signing in, personal password, why shared logins are forbidden, patient confidentiality, the live indicator, what to do when "Reconnecting…" shows.
2. **Reception/cashier:** search before registering, duplicates, building a request, deposits and part-payments, receipts, printing labels, releasing reports.
3. **Scientists:** specimen receipt/rejection, work queue, result entry, flags, comments, submit; returned results.
4. **Reviewers:** verification checklist, return reasons, approval, amendments and why a reason is mandatory.
5. **Manager/admin:** catalogue and price control, workflow model, permissions, audit log, backups and the restore drill, stock alerts.
Give each person a one-page "first week" card and keep paper downtime forms for the first month.

## 7. Go-live and operations
* Freeze configuration, restore a clean backup (or start from an empty database), enter real opening stock, create real accounts.
* Run in parallel with paper for 1–2 weeks; reconcile daily cash and reports.
* Daily: check *Backup & Recovery* health (green), copy backups off-site. Weekly: *Verify* a backup, review audit log for failed logins and amendments. Monthly: review users (disable leavers), reference ranges, price list.
* Upgrades: take and verify a backup, stop the app, replace files, `npm install --omit=dev`, start (schema updates are idempotent), rerun UAT items 2, 5, 8, 10.

## 8. Remote access (optional, future)
Do **not** open the port to the internet. Use a VPN (WireGuard/Tailscale) into the LAN or a TLS reverse proxy with additional authentication. No code change is required; keep `SECURE_COOKIES=1`.

## 9. Data protection (Ghana)
The system supports the technical measures expected under the **Data Protection Act, 2012 (Act 843)** and health-record confidentiality duties: individual accounts, role-based access, audit trail of record views/changes, encryption in transit (HTTPS), hashed passwords, backups, controlled amendments, no internet dependency. Legal compliance additionally needs *organisational* steps outside the software: registering the laboratory as a data controller with the Data Protection Commission, a privacy notice/consent wording at registration, a retention and disposal policy, staff confidentiality agreements, physical security of the host, disk encryption (BitLocker) on the host and backup media, and a breach-response procedure. Have these reviewed by your legal adviser.
