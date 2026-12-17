-- LIMS schema (PostgreSQL). Idempotent: safe to run at every start.

CREATE TABLE IF NOT EXISTS counters (
  name TEXT NOT NULL, period TEXT NOT NULL DEFAULT '', value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (name, period)
);

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());

-- ---------- identity & access ----------
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, description TEXT DEFAULT '', is_system BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE, permission TEXT NOT NULL,
  PRIMARY KEY (role_id, permission)
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username TEXT UNIQUE NOT NULL, full_name TEXT NOT NULL, email TEXT DEFAULT '', title TEXT DEFAULT '',
  password_hash TEXT NOT NULL, must_change_password BOOLEAN NOT NULL DEFAULT false,
  role_id INTEGER NOT NULL REFERENCES roles(id), active BOOLEAN NOT NULL DEFAULT true,
  failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until TIMESTAMPTZ, last_login TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL, ip TEXT
);
CREATE TABLE IF NOT EXISTS audit_log (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, ts TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id INTEGER, username TEXT, action TEXT NOT NULL, entity TEXT, entity_id TEXT,
  details JSONB, ip TEXT
);
CREATE INDEX IF NOT EXISTS audit_ts ON audit_log (ts DESC);
CREATE INDEX IF NOT EXISTS audit_entity ON audit_log (entity, entity_id);

-- ---------- patients ----------
CREATE TABLE IF NOT EXISTS corporate_clients (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT UNIQUE NOT NULL, contact TEXT DEFAULT '', phone TEXT DEFAULT '', email TEXT DEFAULT '',
  discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0, credit_limit NUMERIC(12,2) NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS patients (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  patient_no TEXT UNIQUE NOT NULL, full_name TEXT NOT NULL, name_key TEXT NOT NULL,
  dob DATE, age_years INTEGER, age_recorded_on DATE, sex TEXT NOT NULL CHECK (sex IN ('M','F','O')),
  phone TEXT DEFAULT '', phone_key TEXT DEFAULT '', address TEXT DEFAULT '',
  emergency_name TEXT DEFAULT '', emergency_phone TEXT DEFAULT '',
  referring_doctor TEXT DEFAULT '', referring_facility TEXT DEFAULT '',
  corporate_id INTEGER REFERENCES corporate_clients(id), corporate_ref TEXT DEFAULT '',
  registered_at TIMESTAMPTZ NOT NULL DEFAULT now(), registered_by INTEGER REFERENCES users(id),
  active BOOLEAN NOT NULL DEFAULT true, rev INTEGER NOT NULL DEFAULT 1,
  CHECK (dob IS NOT NULL OR age_years IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS patients_name ON patients (name_key);
CREATE INDEX IF NOT EXISTS patients_phone ON patients (phone_key);

-- ---------- catalogue ----------
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name TEXT UNIQUE NOT NULL, active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS tests (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, category_id INTEGER REFERENCES categories(id),
  price NUMERIC(12,2) NOT NULL CHECK (price >= 0),
  specimen_type TEXT NOT NULL DEFAULT '', container TEXT DEFAULT '', method TEXT DEFAULT '',
  tat_hours NUMERIC(7,1) NOT NULL DEFAULT 24, outsourced BOOLEAN NOT NULL DEFAULT false, external_lab TEXT DEFAULT '',
  instructions TEXT DEFAULT '', active BOOLEAN NOT NULL DEFAULT true, rev INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS test_parameters (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  code TEXT NOT NULL, name TEXT NOT NULL, unit TEXT DEFAULT '',
  result_type TEXT NOT NULL DEFAULT 'numeric' CHECK (result_type IN ('numeric','qualitative','text')),
  options JSONB NOT NULL DEFAULT '[]', abnormal_options JSONB NOT NULL DEFAULT '[]',
  decimals INTEGER NOT NULL DEFAULT 1, critical_low NUMERIC, critical_high NUMERIC,
  sort_order INTEGER NOT NULL DEFAULT 0, active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (test_id, code)
);
CREATE TABLE IF NOT EXISTS reference_ranges (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  parameter_id INTEGER NOT NULL REFERENCES test_parameters(id) ON DELETE CASCADE,
  sex TEXT NOT NULL DEFAULT 'A' CHECK (sex IN ('M','F','A')),
  age_min_days INTEGER NOT NULL DEFAULT 0, age_max_days INTEGER NOT NULL DEFAULT 365000,
  low NUMERIC, high NUMERIC, text_range TEXT DEFAULT '', notes TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS packages (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code TEXT UNIQUE NOT NULL, name TEXT NOT NULL, price NUMERIC(12,2) NOT NULL CHECK (price >= 0),
  active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS package_tests (
  package_id INTEGER NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  test_id INTEGER NOT NULL REFERENCES tests(id), PRIMARY KEY (package_id, test_id)
);
CREATE TABLE IF NOT EXISTS corporate_prices (
  corporate_id INTEGER NOT NULL REFERENCES corporate_clients(id) ON DELETE CASCADE,
  test_id INTEGER NOT NULL REFERENCES tests(id), price NUMERIC(12,2) NOT NULL CHECK (price >= 0),
  PRIMARY KEY (corporate_id, test_id)
);

-- ---------- requests, specimens ----------
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_no TEXT UNIQUE NOT NULL, patient_id INTEGER NOT NULL REFERENCES patients(id),
  corporate_id INTEGER REFERENCES corporate_clients(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','completed','cancelled')),
  priority TEXT NOT NULL DEFAULT 'routine' CHECK (priority IN ('routine','urgent','stat')),
  referring_doctor TEXT DEFAULT '', referring_facility TEXT DEFAULT '', clinical_notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_by INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS requests_patient ON requests (patient_id);
CREATE INDEX IF NOT EXISTS requests_created ON requests (created_at);

CREATE TABLE IF NOT EXISTS specimens (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  specimen_no TEXT UNIQUE NOT NULL, request_id INTEGER NOT NULL REFERENCES requests(id),
  specimen_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'awaiting_collection' CHECK (status IN
    ('awaiting_collection','collected','received','accepted','rejected','processing','completed','referred')),
  collected_at TIMESTAMPTZ, collected_by INTEGER REFERENCES users(id),
  received_at TIMESTAMPTZ, received_by INTEGER REFERENCES users(id),
  accepted_by INTEGER REFERENCES users(id), reject_reason TEXT DEFAULT '', reject_category TEXT DEFAULT '',
  external_lab TEXT DEFAULT '', sent_external_at TIMESTAMPTZ,
  storage_location TEXT DEFAULT '', stored_at TIMESTAMPTZ, disposed_at TIMESTAMPTZ, disposed_by INTEGER REFERENCES users(id),
  replaces_id INTEGER REFERENCES specimens(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  rev INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS specimens_req ON specimens (request_id);
CREATE INDEX IF NOT EXISTS specimens_status ON specimens (status);
CREATE TABLE IF NOT EXISTS specimen_events (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, specimen_id INTEGER NOT NULL REFERENCES specimens(id),
  status TEXT NOT NULL, user_id INTEGER REFERENCES users(id), note TEXT DEFAULT '', ts TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS request_items (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id INTEGER NOT NULL REFERENCES requests(id), test_id INTEGER NOT NULL REFERENCES tests(id),
  package_id INTEGER REFERENCES packages(id), specimen_id INTEGER REFERENCES specimens(id),
  price NUMERIC(12,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','in_progress','submitted','approved','rejected','referred','cancelled')),
  assigned_to INTEGER REFERENCES users(id), due_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ, submitted_at TIMESTAMPTZ, approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS items_req ON request_items (request_id);
CREATE INDEX IF NOT EXISTS items_status ON request_items (status);

-- ---------- results ----------
CREATE TABLE IF NOT EXISTS result_sets (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  item_id INTEGER NOT NULL REFERENCES request_items(id), version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','returned','approved','superseded')),
  comment TEXT DEFAULT '', interpretation TEXT DEFAULT '',
  amends_set_id INTEGER REFERENCES result_sets(id), amendment_reason TEXT DEFAULT '', return_reason TEXT DEFAULT '',
  entered_by INTEGER REFERENCES users(id), entered_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  submitted_by INTEGER REFERENCES users(id), submitted_at TIMESTAMPTZ,
  approved_by INTEGER REFERENCES users(id), approved_at TIMESTAMPTZ,
  rev INTEGER NOT NULL DEFAULT 1, has_critical BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (item_id, version)
);
CREATE TABLE IF NOT EXISTS result_values (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  set_id INTEGER NOT NULL REFERENCES result_sets(id) ON DELETE CASCADE,
  parameter_id INTEGER NOT NULL REFERENCES test_parameters(id),
  parameter_name TEXT NOT NULL, unit TEXT DEFAULT '', value TEXT DEFAULT '', numeric_value NUMERIC,
  flag TEXT DEFAULT '' CHECK (flag IN ('','L','H','LL','HH','A')), ref_text TEXT DEFAULT '',
  comment TEXT DEFAULT '', UNIQUE (set_id, parameter_id)
);

-- ---------- reports ----------
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_no TEXT UNIQUE NOT NULL, request_id INTEGER NOT NULL REFERENCES requests(id), version INTEGER NOT NULL,
  snapshot JSONB NOT NULL, amendment_reason TEXT DEFAULT '', superseded BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_by INTEGER REFERENCES users(id),
  UNIQUE (request_id, version)
);
CREATE TABLE IF NOT EXISTS report_deliveries (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, report_id INTEGER NOT NULL REFERENCES reports(id),
  method TEXT NOT NULL CHECK (method IN ('print','pdf','email','secure_link')), recipient TEXT DEFAULT '',
  token_hash TEXT, expires_at TIMESTAMPTZ, downloads INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'done', ts TIMESTAMPTZ NOT NULL DEFAULT now(), user_id INTEGER REFERENCES users(id)
);

-- ---------- billing ----------
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_no TEXT UNIQUE NOT NULL, request_id INTEGER UNIQUE NOT NULL REFERENCES requests(id),
  patient_id INTEGER NOT NULL REFERENCES patients(id), corporate_id INTEGER REFERENCES corporate_clients(id),
  subtotal NUMERIC(12,2) NOT NULL DEFAULT 0, adjustments NUMERIC(12,2) NOT NULL DEFAULT 0,
  total NUMERIC(12,2) NOT NULL DEFAULT 0, paid NUMERIC(12,2) NOT NULL DEFAULT 0,
  balance NUMERIC(12,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','partial','paid','overpaid')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_by INTEGER REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS invoice_lines (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  description TEXT NOT NULL, test_id INTEGER REFERENCES tests(id), package_id INTEGER REFERENCES packages(id),
  qty INTEGER NOT NULL DEFAULT 1, unit_price NUMERIC(12,2) NOT NULL, amount NUMERIC(12,2) NOT NULL
);
CREATE TABLE IF NOT EXISTS invoice_adjustments (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id),
  kind TEXT NOT NULL CHECK (kind IN ('discount','adjustment')), amount NUMERIC(12,2) NOT NULL,
  reason TEXT NOT NULL, user_id INTEGER REFERENCES users(id), ts TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, receipt_no TEXT UNIQUE NOT NULL,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id), kind TEXT NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment','refund')),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0), method TEXT NOT NULL, reference TEXT DEFAULT '',
  reason TEXT DEFAULT '', received_by INTEGER REFERENCES users(id), ts TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_ts ON payments (ts);

-- ---------- inventory ----------
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name TEXT UNIQUE NOT NULL, contact TEXT DEFAULT '',
  phone TEXT DEFAULT '', email TEXT DEFAULT '', active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS inv_items (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, code TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Consumable', unit TEXT NOT NULL DEFAULT 'unit',
  reorder_level NUMERIC(12,2) NOT NULL DEFAULT 0, active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS inv_batches (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES inv_items(id),
  lot_no TEXT NOT NULL DEFAULT '', expiry DATE, qty NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (qty >= 0),
  unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0, supplier_id INTEGER REFERENCES suppliers(id),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS batches_item ON inv_batches (item_id);
CREATE TABLE IF NOT EXISTS inv_transactions (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES inv_items(id),
  batch_id INTEGER REFERENCES inv_batches(id),
  type TEXT NOT NULL CHECK (type IN ('receive','consume','adjust','damage','expire')),
  qty NUMERIC(12,2) NOT NULL, reason TEXT DEFAULT '', ref TEXT DEFAULT '',
  user_id INTEGER REFERENCES users(id), ts TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS test_consumption (
  test_id INTEGER NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES inv_items(id), qty NUMERIC(12,2) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (test_id, item_id)
);
CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, po_no TEXT UNIQUE NOT NULL,
  supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  status TEXT NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered','received','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_by INTEGER REFERENCES users(id), received_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS po_lines (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES inv_items(id), qty NUMERIC(12,2) NOT NULL CHECK (qty > 0),
  unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0
);

-- ---------- backups ----------
CREATE TABLE IF NOT EXISTS backups (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, filename TEXT NOT NULL, size_bytes INTEGER NOT NULL DEFAULT 0,
  kind TEXT NOT NULL DEFAULT 'manual', status TEXT NOT NULL DEFAULT 'ok', verified_at TIMESTAMPTZ, verify_result TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_by INTEGER
);

-- ---------- approved / partner laboratories (managed by administrators) ----------
CREATE TABLE IF NOT EXISTS partner_labs (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL, license_no TEXT NOT NULL DEFAULT '', regulator TEXT NOT NULL DEFAULT '', lab_type TEXT NOT NULL DEFAULT '',
  accreditation TEXT NOT NULL DEFAULT '', region TEXT NOT NULL DEFAULT '', town TEXT NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', specialties TEXT NOT NULL DEFAULT '',
  approval_status TEXT NOT NULL DEFAULT 'approved' CHECK (approval_status IN ('approved','pending','suspended','revoked')),
  approved_on DATE, approval_expiry DATE, notes TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_by INTEGER REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), rev INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS partner_labs_name ON partner_labs (lower(name), lower(town));
ALTER TABLE specimens ADD COLUMN IF NOT EXISTS external_lab_id INTEGER REFERENCES partner_labs(id);

-- ---------- equipment register (analysers, imaging modalities, PACS) ----------
CREATE TABLE IF NOT EXISTS equipment (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('analyser','modality','pacs')),
  name TEXT NOT NULL UNIQUE, make TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', serial_no TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '',
  protocol TEXT NOT NULL DEFAULT '', host TEXT NOT NULL DEFAULT '', port INTEGER, ae_title TEXT NOT NULL DEFAULT '',
  base_url TEXT NOT NULL DEFAULT '', username TEXT NOT NULL DEFAULT '', password TEXT NOT NULL DEFAULT '', viewer_url TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', active BOOLEAN NOT NULL DEFAULT true,
  last_test_at TIMESTAMPTZ, last_test_ok BOOLEAN, last_test_msg TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_by INTEGER REFERENCES users(id), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), rev INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS equipment_log (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, equipment_id INTEGER NOT NULL REFERENCES equipment(id),
  event TEXT NOT NULL, ok BOOLEAN NOT NULL DEFAULT true, detail TEXT NOT NULL DEFAULT '', user_id INTEGER REFERENCES users(id), ts TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS equipment_log_eq ON equipment_log (equipment_id, id DESC);

-- ---------- imaging orders (studies live in the PACS; only the link and the reports are kept here) ----------
CREATE TABLE IF NOT EXISTS imaging_orders (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, accession_no TEXT UNIQUE NOT NULL,
  patient_id INTEGER NOT NULL REFERENCES patients(id), request_id INTEGER REFERENCES requests(id),
  modality TEXT NOT NULL, procedure_name TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'routine' CHECK (priority IN ('routine','urgent','stat')),
  clinical_info TEXT NOT NULL DEFAULT '', referring_doctor TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered','performed','reported','cancelled')),
  modality_id INTEGER REFERENCES equipment(id), pacs_id INTEGER REFERENCES equipment(id),
  pacs_study_id TEXT, study_uid TEXT, study_date TEXT, study_desc TEXT NOT NULL DEFAULT '', synced_at TIMESTAMPTZ,
  cancel_reason TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_by INTEGER REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), rev INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS imaging_patient ON imaging_orders (patient_id);
CREATE TABLE IF NOT EXISTS imaging_reports (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES imaging_orders(id), version INTEGER NOT NULL,
  findings TEXT NOT NULL DEFAULT '', impression TEXT NOT NULL DEFAULT '', amendment_reason TEXT NOT NULL DEFAULT '',
  reported_by INTEGER REFERENCES users(id), reported_at TIMESTAMPTZ NOT NULL DEFAULT now(), superseded BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (order_id, version)
);

-- ---------- analyser result import (HL7 over MLLP) ----------
ALTER TABLE equipment ADD COLUMN IF NOT EXISTS listen_port INTEGER;
ALTER TABLE result_sets ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT '';
CREATE TABLE IF NOT EXISTS analyser_map (
  equipment_id INTEGER NOT NULL REFERENCES equipment(id) ON DELETE CASCADE, code TEXT NOT NULL,
  parameter_id INTEGER NOT NULL REFERENCES test_parameters(id), PRIMARY KEY (equipment_id, code)
);
CREATE TABLE IF NOT EXISTS analyser_inbox (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, equipment_id INTEGER NOT NULL REFERENCES equipment(id),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(), remote TEXT NOT NULL DEFAULT '', msg_type TEXT NOT NULL DEFAULT '', sample_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('imported','partial','unmatched','held','error','ignored')), detail TEXT NOT NULL DEFAULT '', items_imported INTEGER NOT NULL DEFAULT 0, raw TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS analyser_inbox_eq ON analyser_inbox (equipment_id, id DESC);
