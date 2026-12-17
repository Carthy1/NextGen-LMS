// Permission catalogue + default roles. Roles are editable in the UI; these are only the first-run defaults.
const PERMISSIONS = {
  'users.manage': 'Create/edit users, reset passwords',
  'roles.manage': 'Edit role permissions',
  'settings.manage': 'Change system settings and branding',
  'backup.manage': 'Create, verify and restore backups',
  'audit.view': 'View audit log',
  'system.health': 'View system health',
  'workflow.configure': 'Choose the laboratory workflow model',
  'patients.view': 'View patient records', 'patients.create': 'Register patients', 'patients.update': 'Edit patient details',
  'catalogue.view': 'View test catalogue', 'catalogue.manage': 'Add/edit/deactivate tests and packages', 'catalogue.price': 'Change test prices',
  'requests.view': 'View investigation requests', 'requests.create': 'Create investigation requests', 'requests.cancel': 'Cancel an investigation on a request', 'patients.merge': 'Merge duplicate patient records',
  'specimens.view': 'View specimens', 'specimens.collect': 'Collect specimens', 'specimens.receive': 'Receive/accept specimens',
  'specimens.manage': 'Reject, refer, store, dispose specimens',
  'results.view': 'View work queues and results', 'results.enter': 'Enter and submit results', 'results.approve': 'Review, return and approve results',
  'results.amend': 'Amend approved results', 'results.reassign': 'Assign work to staff',
  'reports.view': 'View reports', 'reports.generate': 'Generate/print/download reports', 'reports.deliver': 'Deliver reports (email/secure link)',
  'billing.view': 'View invoices and payments', 'billing.payment': 'Record payments', 'billing.discount': 'Apply discounts and adjustments',
  'billing.refund': 'Issue refunds', 'billing.reports': 'Financial reports',
  'inventory.view': 'View inventory', 'inventory.manage': 'Manage items, suppliers, stock', 'inventory.consume': 'Record stock consumption',
  'equipment.view': 'View the equipment register and connection logs', 'equipment.manage': 'Add, edit and test analysers, imaging modalities and PACS connections',
  'imaging.view': 'View imaging orders and open studies', 'imaging.order': 'Create, sync and cancel imaging orders', 'imaging.report': 'Write and amend imaging reports',
  'labs.view': 'View the approved laboratories register', 'labs.manage': 'Add, edit, import and deactivate approved laboratories',
  'analytics.view': 'View dashboards and reports', 'analytics.export': 'Export reports',
};
const all = Object.keys(PERMISSIONS);
const views = all.filter((p) => p.endsWith('.view'));

const DEFAULT_ROLES = [
  { code: 'super_admin', name: 'Super Administrator', description: 'Full access to every function. Separation-of-duties rules in the workflow (e.g. no self-approval) still apply.',
    perms: all },
  { code: 'lab_manager', name: 'Laboratory Manager', description: 'Manages tests, staff assignments, workflow and monitors operations.',
    perms: ['workflow.configure', 'requests.cancel', 'patients.merge', 'patients.view', 'catalogue.view', 'catalogue.manage', 'catalogue.price', 'requests.view', 'specimens.view', 'specimens.manage',
      'results.view', 'results.reassign', 'reports.view', 'billing.view', 'billing.discount', 'billing.refund', 'billing.reports',
      'inventory.view', 'inventory.manage', 'inventory.consume', 'analytics.view', 'analytics.export', 'audit.view', 'system.health', 'labs.view', 'labs.manage', 'equipment.view', 'imaging.view', 'imaging.order', 'imaging.report'] },
  { code: 'receptionist', name: 'Receptionist', description: 'Registration, requests, specimen reception, invoices and payments.',
    perms: ['patients.view', 'patients.create', 'patients.update', 'catalogue.view', 'requests.view', 'requests.create', 'specimens.view', 'specimens.collect',
      'specimens.receive', 'billing.view', 'billing.payment', 'reports.view', 'reports.generate', 'imaging.view', 'imaging.order'] },
  { code: 'scientist', name: 'Laboratory Scientist', description: 'Processes specimens, enters and submits results.',
    perms: ['patients.view', 'catalogue.view', 'requests.view', 'specimens.view', 'specimens.collect', 'specimens.receive', 'specimens.manage',
      'results.view', 'results.enter', 'inventory.view', 'inventory.consume', 'reports.view', 'labs.view', 'imaging.view'] },
  { code: 'reviewer', name: 'Laboratory Reviewer/Approver', description: 'Reviews, returns, approves and amends results.',
    perms: ['patients.view', 'requests.view', 'specimens.view', 'results.view', 'results.approve', 'results.amend', 'reports.view', 'reports.generate', 'reports.deliver', 'imaging.view', 'imaging.report'] },
  { code: 'cashier', name: 'Cashier', description: 'Payments, receipts and balances.',
    perms: ['patients.view', 'requests.view', 'billing.view', 'billing.payment', 'billing.reports', 'reports.view'] },
  { code: 'inventory_officer', name: 'Inventory Officer', description: 'Manages reagents and consumables.',
    perms: ['inventory.view', 'inventory.manage', 'inventory.consume', 'catalogue.view'] },
  { code: 'management', name: 'Management / Read-only', description: 'Read-only operational and financial oversight.',
    perms: [...views, 'billing.reports', 'analytics.export', 'system.health', 'audit.view'] },
];

const DEFAULT_SETTINGS = {
  'lab.name': 'Diagnostic Laboratory', 'lab.address': '', 'lab.phone': '', 'lab.email': '', 'lab.footer': 'This report is valid only when approved and signed electronically.',
  'workflow.mode': 'two',
  'billing.currency': 'GHS', 'billing.payment_methods': ['Cash', 'Mobile Money', 'Bank Transfer', 'Card'],
  'billing.require_payment_before_release': false,
  'delivery.methods': ['print', 'pdf', 'email', 'secure_link'], 'delivery.link_hours': 72,
  'inventory.auto_consume': false, 'inventory.expiry_alert_days': 60,
  'session.idle_minutes': 30, 'backup.interval_hours': 6, 'backup.retain': 30,
  'specimen.reject_reasons': ['Insufficient volume', 'Haemolysed', 'Clotted', 'Wrong container', 'Unlabelled / mislabelled', 'Contaminated', 'Delayed delivery', 'Other'],
  'report.show_interpretation': true,
  'patient.no_prefix': 'PT',
  'smtp.host': '', 'smtp.port': 587, 'smtp.secure': false, 'smtp.user': '', 'smtp.password': '', 'smtp.from': '',
};
const DEFAULT_CATEGORIES = ['Haematology', 'Clinical Chemistry', 'Microbiology', 'Serology', 'Parasitology', 'Immunology', 'Histopathology', 'Urinalysis'];

module.exports = { PERMISSIONS, DEFAULT_ROLES, DEFAULT_SETTINGS, DEFAULT_CATEGORIES };
