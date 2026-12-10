# On-Premise Medical LIMS (FastAPI + Jinja2 + HTMX)

Standalone, offline-capable Laboratory Information Management System for a diagnostic laboratory operating over a local area network (LAN).

## Quick Start (Windows / Linux)

1. Create a virtual environment and install dependencies:
   ```bash
   python -m venv .venv
   # Windows: .venv\Scripts\activate
   # Linux:   source .venv/bin/activate
   pip install -r requirements.txt
   ```
2. Copy `.env.example` to `.env` and configure `DATABASE_URL` (PostgreSQL) and `SECRET_KEY`.
3. Seed default users and starter tests:
   ```bash
   python scripts/seed_data.py
   ```
   Default dev accounts: `admin` / `Admin@123!`, `reception` / `Reception@123!`, `tech` / `Tech@123!`, `supervisor` / `Supervisor@123!`.
4. Start the server on LAN (`0.0.0.0:8000`):
   ```bash
   uvicorn app.main:app --host 0.0.0.0 --port 8000
   ```

## Printing & Backups
- **Receipts & A4 Reports:** Use browser print (`Ctrl+P`) on `/orders/{id}/receipt` and `/reports/orders/{id}`.
- **Barcode Labels:** Print `/specimens/{id}/label` to a local thermal label printer.
- **Daily Backups:** Run `scripts/backup_db.sh` via cron/Task Scheduler targeting a local or USB drive.
