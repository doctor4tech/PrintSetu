-- PrintSetu Local-First SQLite Schema — Migration 001
-- Standalone PrintSetu schema.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

-- Organisation hierarchy: Platform -> Business/Shop -> Branch -> Staff -> Customers
CREATE TABLE IF NOT EXISTS businesses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  legal_name TEXT,
  slug TEXT NOT NULL UNIQUE,
  logo_url TEXT,
  address TEXT,
  contact_phone TEXT,
  contact_email TEXT,
  currency TEXT NOT NULL DEFAULT 'INR',
  tax_id TEXT,
  single_shop_mode INTEGER NOT NULL DEFAULT 1,
  loyalty_enabled INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  external_ref TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS branches (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  address TEXT,
  contact_phone TEXT,
  is_open INTEGER NOT NULL DEFAULT 1,
  auto_print INTEGER NOT NULL DEFAULT 0,
  auto_balance INTEGER NOT NULL DEFAULT 1,
  queue_paused INTEGER NOT NULL DEFAULT 0,
  pricing_config_json TEXT NOT NULL,
  settings_json TEXT NOT NULL DEFAULT '{}',
  token_counter INTEGER NOT NULL DEFAULT 0,
  external_ref TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(business_id, code)
);
CREATE INDEX IF NOT EXISTS idx_branches_business ON branches(business_id);

-- RBAC: Users, Custom Roles, Assignments, Individual Overrides, Sessions, Login History
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  business_id TEXT REFERENCES businesses(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  phone TEXT,
  password_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  mfa_enabled INTEGER NOT NULL DEFAULT 0,
  mfa_secret_enc TEXT,
  failed_login_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_business ON users(business_id);

CREATE TABLE IF NOT EXISTS custom_roles (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  role_code TEXT NOT NULL,
  label TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(business_id, role_code)
);

CREATE TABLE IF NOT EXISTS user_role_assignments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  business_id TEXT REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branches(id) ON DELETE CASCADE,
  role_code TEXT NOT NULL,
  granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_role_assignments_user ON user_role_assignments(user_id);

CREATE TABLE IF NOT EXISTS user_permission_overrides (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branches(id) ON DELETE CASCADE,
  permission_key TEXT NOT NULL,
  effect TEXT NOT NULL CHECK (effect IN ('ALLOW', 'DENY')),
  reason TEXT,
  granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  expires_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_perm_overrides_user ON user_permission_overrides(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  device_label TEXT,
  ip_address TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS login_history (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  email TEXT NOT NULL,
  success INTEGER NOT NULL,
  reason TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_history_created ON login_history(created_at DESC);

CREATE TABLE IF NOT EXISTS paired_devices (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  device_type TEXT NOT NULL CHECK (device_type IN ('ANDROID_COUNTER', 'DESKTOP_AGENT', 'CLOUD_RELAY')),
  token_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

-- Printers, capabilities & best-effort telemetry (never fabricate supply percentages)
CREATE TABLE IF NOT EXISTS printers (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  model TEXT,
  driver_type TEXT NOT NULL DEFAULT 'windows' CHECK (driver_type IN ('windows', 'mock')),
  supports_color INTEGER NOT NULL DEFAULT 0,
  supports_duplex INTEGER NOT NULL DEFAULT 0,
  supported_paper_sizes_json TEXT NOT NULL DEFAULT '["A4"]',
  priority INTEGER NOT NULL DEFAULT 100,
  enabled INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (state IN ('READY','PRINTING','WARNING','PAUSED','OFFLINE','ERROR','UNKNOWN')),
  queue_length INTEGER NOT NULL DEFAULT 0 CHECK (queue_length >= 0),
  paper_level_percent INTEGER CHECK (paper_level_percent IS NULL OR (paper_level_percent BETWEEN 0 AND 100)),
  toner_level_percent INTEGER CHECK (toner_level_percent IS NULL OR (toner_level_percent BETWEEN 0 AND 100)),
  ink_level_percent INTEGER CHECK (ink_level_percent IS NULL OR (ink_level_percent BETWEEN 0 AND 100)),
  supplies_status TEXT NOT NULL DEFAULT 'Status unavailable',
  alerts_json TEXT NOT NULL DEFAULT '[]',
  status_detail TEXT,
  checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(branch_id, name)
);
CREATE INDEX IF NOT EXISTS idx_printers_branch ON printers(branch_id);

-- Extra services & pricing rules
CREATE TABLE IF NOT EXISTS extra_services (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  service_key TEXT NOT NULL,
  label TEXT NOT NULL,
  price_paise INTEGER NOT NULL CHECK (price_paise >= 0),
  price_unit TEXT NOT NULL CHECK (price_unit IN ('ORDER', 'COPY', 'PAGE')),
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE(branch_id, service_key)
);

-- Optional customers & verified loyalty
CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  name TEXT,
  phone TEXT,
  phone_verified_at TEXT,
  email TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(business_id, phone)
);

CREATE TABLE IF NOT EXISTS loyalty_accounts (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  eligible_prints INTEGER NOT NULL DEFAULT 0 CHECK (eligible_prints >= 0),
  points_balance INTEGER NOT NULL DEFAULT 0 CHECK (points_balance >= 0),
  free_prints_earned INTEGER NOT NULL DEFAULT 0 CHECK (free_prints_earned >= 0),
  free_prints_redeemed INTEGER NOT NULL DEFAULT 0 CHECK (free_prints_redeemed >= 0),
  updated_at TEXT NOT NULL,
  UNIQUE(business_id, customer_id)
);

CREATE TABLE IF NOT EXISTS loyalty_otp_challenges (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('VERIFY_PHONE', 'REDEEM_REWARD')),
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loyalty_transactions (
  id TEXT PRIMARY KEY,
  loyalty_account_id TEXT NOT NULL REFERENCES loyalty_accounts(id) ON DELETE CASCADE,
  order_id TEXT,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('EARN', 'RESERVE', 'REDEEM', 'RELEASE', 'ADJUST')),
  delta_prints INTEGER NOT NULL DEFAULT 0,
  delta_points INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL UNIQUE,
  note TEXT,
  created_at TEXT NOT NULL
);

-- Orders, files & print jobs
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  token_number TEXT NOT NULL,
  tracking_token_hash TEXT UNIQUE,
  tracking_expires_at TEXT,
  idempotency_key TEXT,
  source_type TEXT NOT NULL CHECK (source_type IN ('CUSTOMER_UPLOAD','COUNTER_ORDER','COUNTER_PHOTOCOPY','PASSPORT_PHOTO','ID_CARD','PDF_UTILITY')),
  customer_name TEXT,
  customer_phone TEXT,
  status TEXT NOT NULL CHECK (status IN ('UPLOADED','PROCESSING','AWAITING_PAYMENT','PAYMENT_CONFIRMED','QUEUED','PRINTING','COMPLETED','FAILED','CANCELLED','COLLECTED')),
  payment_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('UNPAID','PARTIALLY_PAID','PAID','PARTIALLY_REFUNDED','REFUNDED')),
  currency TEXT NOT NULL DEFAULT 'INR',
  subtotal_paise INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_paise >= 0),
  discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  tax_paise INTEGER NOT NULL DEFAULT 0 CHECK (tax_paise >= 0),
  total_paise INTEGER NOT NULL DEFAULT 0 CHECK (total_paise >= 0),
  paid_paise INTEGER NOT NULL DEFAULT 0 CHECK (paid_paise >= 0),
  refunded_paise INTEGER NOT NULL DEFAULT 0 CHECK (refunded_paise >= 0),
  pricing_snapshot_json TEXT NOT NULL,
  notes TEXT,
  rating INTEGER CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
  rating_comment TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(branch_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_orders_branch_status ON orders(branch_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_business ON orders(business_id, created_at DESC);

CREATE TABLE IF NOT EXISTS uploaded_files (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  sha256_hash TEXT NOT NULL,
  page_count INTEGER,
  expires_at TEXT,
  deleted_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS print_jobs (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  file_id TEXT REFERENCES uploaded_files(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('UPLOADED','PROCESSING','AWAITING_PAYMENT','PAYMENT_CONFIRMED','QUEUED','PRINTING','COMPLETED','FAILED','CANCELLED','COLLECTED','RECONCILE_REQUIRED')),
  is_color INTEGER NOT NULL DEFAULT 0,
  is_duplex INTEGER NOT NULL DEFAULT 0,
  copies INTEGER NOT NULL DEFAULT 1 CHECK (copies BETWEEN 1 AND 500),
  paper_size TEXT NOT NULL DEFAULT 'A4',
  orientation TEXT NOT NULL DEFAULT 'portrait' CHECK (orientation IN ('portrait', 'landscape')),
  page_range TEXT NOT NULL DEFAULT 'all',
  page_scaling TEXT NOT NULL DEFAULT 'fit' CHECK (page_scaling IN ('actual', 'fit', 'shrink', 'custom')),
  custom_scale_percent INTEGER,
  collate_copies INTEGER NOT NULL DEFAULT 1,
  requested_printer TEXT,
  assigned_printer TEXT,
  override_incompatible INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_print_jobs_queue ON print_jobs(branch_id, status, created_at ASC);

CREATE TABLE IF NOT EXISTS order_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events(order_id, created_at ASC);

-- Payments, invoices, refunds & approval workflows
CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('CASH', 'UPI', 'ONLINE', 'LOYALTY')),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'FAILED', 'REFUNDED')),
  provider TEXT,
  provider_ref TEXT UNIQUE,
  idempotency_key TEXT UNIQUE,
  verified_server_side INTEGER NOT NULL DEFAULT 0,
  recorded_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  invoice_number TEXT NOT NULL UNIQUE,
  snapshot_json TEXT NOT NULL,
  issued_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branches(id) ON DELETE CASCADE,
  operation TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  payload_json TEXT NOT NULL,
  old_value_json TEXT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  requested_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  decided_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  decision_note TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  payment_id TEXT REFERENCES payments(id) ON DELETE SET NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING_APPROVAL', 'COMPLETED', 'REJECTED')),
  requested_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  approved_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL,
  completed_at TEXT
);

-- Inventory & suppliers
CREATE TABLE IF NOT EXISTS inventory_items (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('PAPER', 'INK', 'TONER', 'BINDING', 'LAMINATION', 'OTHER')),
  unit TEXT NOT NULL DEFAULT 'unit',
  quantity REAL NOT NULL DEFAULT 0,
  reorder_threshold REAL NOT NULL DEFAULT 0,
  supplier_name TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(branch_id, sku)
);

CREATE TABLE IF NOT EXISTS inventory_movements (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  delta REAL NOT NULL,
  reason TEXT NOT NULL,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

-- Generic customer-defined ID card templates
CREATE TABLE IF NOT EXISTS id_card_templates (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  width_mm REAL NOT NULL DEFAULT 85.6,
  height_mm REAL NOT NULL DEFAULT 54,
  primary_color TEXT NOT NULL DEFAULT '#0f766e',
  fields_schema_json TEXT NOT NULL DEFAULT '[]',
  back_instructions TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Optional cloud sync queue
CREATE TABLE IF NOT EXISTS sync_queue (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'RETRY', 'SYNCED', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  last_error TEXT,
  synced_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Tamper-evident hash-chained audit logs (append-only)
CREATE TABLE IF NOT EXISTS audit_logs (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  business_id TEXT,
  branch_id TEXT,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  old_value_json TEXT,
  new_value_json TEXT,
  reason TEXT,
  prev_hash TEXT NOT NULL,
  entry_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_business_seq ON audit_logs(business_id, seq DESC);

-- Application settings & update history
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS update_logs (
  id TEXT PRIMARY KEY,
  from_version TEXT,
  to_version TEXT,
  status TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS backup_logs (
  id TEXT PRIMARY KEY,
  operation TEXT NOT NULL CHECK (operation IN ('BACKUP', 'RESTORE')),
  backup_path TEXT NOT NULL,
  sha256_hash TEXT,
  integrity_ok INTEGER NOT NULL DEFAULT 0,
  actor_user_id TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);
