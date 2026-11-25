-- Phase 12 lane D: light manufacturing (BOMs, production orders, kitting, lots) and the asset register
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_kit BOOLEAN;

ALTER TABLE products ADD COLUMN IF NOT EXISTS tracking TEXT;

CREATE TABLE IF NOT EXISTS boms (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  product_id  TEXT NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  name        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'draft',
  kind        TEXT NOT NULL DEFAULT 'standard',
  output_qty  INTEGER NOT NULL DEFAULT 1,
  yield_pct   NUMERIC(6,2) NOT NULL DEFAULT 100,
  notes       TEXT,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_boms_user_product ON boms (user_id, product_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_boms_user_created_id ON boms (user_id, created_at, id);

CREATE TABLE IF NOT EXISTS bom_lines (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  bom_id                TEXT NOT NULL,
  component_product_id  TEXT NOT NULL,
  qty                   NUMERIC(18,4) NOT NULL DEFAULT 1,
  unit                  TEXT,
  scrap_pct             NUMERIC(6,2) NOT NULL DEFAULT 0,
  optional              BOOLEAN NOT NULL DEFAULT FALSE,
  sort                  INTEGER NOT NULL DEFAULT 0,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_bom_lines_bom ON bom_lines (user_id, bom_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_bom_lines_component ON bom_lines (user_id, component_product_id);

CREATE TABLE IF NOT EXISTS bom_operations (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  bom_id             TEXT NOT NULL,
  seq                INTEGER NOT NULL DEFAULT 10,
  name               TEXT NOT NULL,
  work_center        TEXT,
  setup_min          INTEGER NOT NULL DEFAULT 0,
  run_min_per_unit   NUMERIC(10,2) NOT NULL DEFAULT 0,
  labour_rate_minor  BIGINT NOT NULL DEFAULT 0,
  instructions       TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_bom_operations_bom ON bom_operations (user_id, bom_id);

CREATE TABLE IF NOT EXISTS production_orders (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  number                TEXT NOT NULL,
  product_id            TEXT NOT NULL,
  bom_id                TEXT NOT NULL,
  bom_snapshot          TEXT NOT NULL DEFAULT '{}',
  qty_planned           INTEGER NOT NULL,
  qty_completed         INTEGER NOT NULL DEFAULT 0,
  qty_scrapped          INTEGER NOT NULL DEFAULT 0,
  location_id           TEXT,
  status                TEXT NOT NULL DEFAULT 'draft',
  due_at                TIMESTAMPTZ,
  started_at            TIMESTAMPTZ,
  completed_at          TIMESTAMPTZ,
  source_kind           TEXT NOT NULL DEFAULT 'manual',
  source_id             TEXT,
  assigned_staff_ids    TEXT NOT NULL DEFAULT '[]',
  notes                 TEXT,
  currency              TEXT NOT NULL DEFAULT 'USD',
  material_cost_minor   BIGINT NOT NULL DEFAULT 0,
  labour_cost_minor     BIGINT NOT NULL DEFAULT 0,
  overhead_cost_minor   BIGINT NOT NULL DEFAULT 0,
  cost_absorbed_minor   BIGINT NOT NULL DEFAULT 0,
  created_by            TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_production_orders_number ON production_orders (user_id, number);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_orders_status ON production_orders (user_id, status, due_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_orders_product ON production_orders (user_id, product_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_orders_created_id ON production_orders (user_id, created_at, id);

CREATE TABLE IF NOT EXISTS production_consumptions (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  order_id              TEXT NOT NULL,
  component_product_id  TEXT NOT NULL,
  qty_planned           INTEGER NOT NULL DEFAULT 0,
  qty_reserved          INTEGER NOT NULL DEFAULT 0,
  qty_issued            INTEGER NOT NULL DEFAULT 0,
  cost_minor            BIGINT NOT NULL DEFAULT 0,
  std_cost_minor        BIGINT NOT NULL DEFAULT 0,
  optional              BOOLEAN NOT NULL DEFAULT FALSE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_production_consumptions_component ON production_consumptions (user_id, order_id, component_product_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_consumptions_product ON production_consumptions (user_id, component_product_id);

CREATE TABLE IF NOT EXISTS production_operation_logs (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  order_id       TEXT NOT NULL,
  seq            INTEGER NOT NULL DEFAULT 10,
  name           TEXT,
  staff_id       TEXT,
  started_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at       TIMESTAMPTZ,
  minutes        INTEGER,
  qty_good       INTEGER NOT NULL DEFAULT 0,
  qty_scrap      INTEGER NOT NULL DEFAULT 0,
  rate_minor     BIGINT NOT NULL DEFAULT 0,
  time_entry_id  TEXT,
  created_by     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_operation_logs_order ON production_operation_logs (user_id, order_id, seq);

CREATE INDEX ASYNC IF NOT EXISTS idx_production_operation_logs_staff ON production_operation_logs (user_id, staff_id, started_at);

CREATE TABLE IF NOT EXISTS stock_lots (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL,
  product_id   TEXT NOT NULL,
  location_id  TEXT,
  lot_code     TEXT NOT NULL,
  expires_at   TIMESTAMPTZ,
  qty_on_hand  INTEGER NOT NULL DEFAULT 0,
  qty_initial  INTEGER NOT NULL DEFAULT 0,
  cost_minor   BIGINT NOT NULL DEFAULT 0,
  received_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  source_kind  TEXT,
  source_id    TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_lots_product ON stock_lots (user_id, product_id, location_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_lots_code ON stock_lots (user_id, lot_code);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_lots_source ON stock_lots (user_id, source_kind, source_id);

CREATE TABLE IF NOT EXISTS stock_lot_moves (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  lot_id      TEXT NOT NULL,
  product_id  TEXT NOT NULL,
  kind        TEXT NOT NULL,
  qty         INTEGER NOT NULL,
  ref_kind    TEXT,
  ref_id      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_lot_moves_lot ON stock_lot_moves (user_id, lot_id);

CREATE INDEX ASYNC IF NOT EXISTS idx_stock_lot_moves_ref ON stock_lot_moves (user_id, ref_kind, ref_id);

CREATE TABLE IF NOT EXISTS assets (
  id                       TEXT PRIMARY KEY,
  user_id                  TEXT NOT NULL,
  code                     TEXT NOT NULL,
  name                     TEXT NOT NULL,
  category                 TEXT,
  serial_number            TEXT,
  location_id              TEXT,
  assigned_staff_id        TEXT,
  purchase_date            DATE,
  cost_minor               BIGINT NOT NULL DEFAULT 0,
  currency                 TEXT NOT NULL DEFAULT 'USD',
  salvage_minor            BIGINT NOT NULL DEFAULT 0,
  useful_life_months       INTEGER NOT NULL DEFAULT 60,
  method                   TEXT NOT NULL DEFAULT 'straight_line',
  status                   TEXT NOT NULL DEFAULT 'in_service',
  disposed_at              TIMESTAMPTZ,
  disposal_proceeds_minor  BIGINT,
  supplier_bill_id         TEXT,
  attachment_ids           TEXT NOT NULL DEFAULT '[]',
  notes                    TEXT,
  created_by               TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_assets_user_status ON assets (user_id, status);

CREATE INDEX ASYNC IF NOT EXISTS idx_assets_user_created_id ON assets (user_id, created_at, id);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_assets_code ON assets (user_id, code);

CREATE TABLE IF NOT EXISTS asset_maintenance (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL,
  asset_id       TEXT NOT NULL,
  kind           TEXT NOT NULL DEFAULT 'preventive',
  title          TEXT,
  due_at         TIMESTAMPTZ,
  done_at        TIMESTAMPTZ,
  interval_days  INTEGER,
  meter_reading  NUMERIC(14,2),
  cost_minor     BIGINT NOT NULL DEFAULT 0,
  notes          TEXT,
  ref_kind       TEXT,
  ref_id         TEXT,
  reminded_at    TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX ASYNC IF NOT EXISTS idx_asset_maintenance_asset ON asset_maintenance (user_id, asset_id, due_at);

CREATE INDEX ASYNC IF NOT EXISTS idx_asset_maintenance_due ON asset_maintenance (user_id, done_at, due_at);

CREATE TABLE IF NOT EXISTS asset_depreciation (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  asset_id           TEXT NOT NULL,
  period_key         TEXT NOT NULL,
  amount_minor       BIGINT NOT NULL,
  accumulated_minor  BIGINT NOT NULL,
  currency           TEXT NOT NULL DEFAULT 'USD',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX ASYNC IF NOT EXISTS uq_asset_depreciation_period ON asset_depreciation (user_id, asset_id, period_key);

CREATE INDEX ASYNC IF NOT EXISTS idx_asset_depreciation_period ON asset_depreciation (user_id, period_key);
