-- Legacy e9dce48 (v0) BFF database, with one in-flight batch and one merge job.
-- Used by store_migration.test.ts.
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE tenants (
  tenant_id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  quota_weighted_ms INTEGER NOT NULL,
  reserved_weighted_ms INTEGER NOT NULL DEFAULT 0,
  settled_weighted_ms INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE quotes (
  quote_id TEXT PRIMARY KEY,
  quote_token TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  project_id TEXT NOT NULL,
  content_revision INTEGER NOT NULL,
  price_version TEXT NOT NULL,
  total_weighted_ms INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE approvals (
  approval_id TEXT PRIMARY KEY,
  execution_intent_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  project_id TEXT NOT NULL,
  content_revision INTEGER NOT NULL,
  price_version TEXT NOT NULL,
  quote_id TEXT NOT NULL REFERENCES quotes(quote_id),
  quote_token TEXT NOT NULL,
  total_weighted_ms INTEGER NOT NULL,
  max_weighted_ms INTEGER NOT NULL,
  item_digests_json TEXT NOT NULL,
  item_routes_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE batches (
  batch_id TEXT PRIMARY KEY,
  approval_id TEXT NOT NULL REFERENCES approvals(approval_id),
  execution_intent_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  project_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  price_version TEXT NOT NULL,
  chaos_mode TEXT NOT NULL DEFAULT 'normal',
  created_at INTEGER NOT NULL
);
CREATE TABLE jobs (
  job_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES batches(batch_id),
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  node_id TEXT NOT NULL,
  node_alias TEXT NOT NULL,
  op TEXT NOT NULL,
  resolved_route TEXT NOT NULL,
  resolved_model TEXT NOT NULL,
  upstream_id TEXT NOT NULL,
  status TEXT NOT NULL,
  reservations_json TEXT NOT NULL,
  artifact_ids_json TEXT NOT NULL DEFAULT '{}',
  preview_urls_json TEXT,
  error_text TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE idempotency_records (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  op TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  batch_id TEXT NOT NULL REFERENCES batches(batch_id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, op, idempotency_key)
);
CREATE TABLE execution_intent_records (
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  execution_intent_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  batch_id TEXT NOT NULL REFERENCES batches(batch_id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, execution_intent_id)
);
CREATE TABLE quota_ledger (
  entry_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  batch_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  reservation_id TEXT NOT NULL,
  fee_kind TEXT NOT NULL,
  phase TEXT NOT NULL,
  weighted_ms INTEGER NOT NULL,
  reason TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE TABLE artifact_owners (
  artifact_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  media_kind TEXT NOT NULL,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE merge_jobs (
  merge_job_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
  project_id TEXT NOT NULL,
  status TEXT NOT NULL,
  clip_artifact_ids_json TEXT NOT NULL,
  audio_artifact_id TEXT,
  output_artifact_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
INSERT INTO tenants VALUES ('tenant_alpha', '旧库客户 A', 15000000, 30000, 0);
INSERT INTO quotes VALUES ('qt_legacy', 'qtok_legacy', 'tenant_alpha', 'proj_leg', 1, 'v1', 30000, 1700000600000, '{}', 1700000000000);
INSERT INTO approvals VALUES ('apr_legacy', 'intent_legacy', 'tenant_alpha', 'proj_leg', 1, 'v1', 'qt_legacy', 'qtok_legacy', 30000, 30000, '{}', '{}', 1700000600000, 1, 1700000000000);
INSERT INTO batches VALUES ('batch_legacy_1', 'apr_legacy', 'intent_legacy', 'tenant_alpha', 'proj_leg', 'idem_legacy_30k', 'dig_legacy', 'v1', 'normal', 1700000000000);
INSERT INTO jobs VALUES ('job_legacy_1', 'batch_legacy_1', 'tenant_alpha', 'n_vid1', 'vid_1', 'video', 'omni', 'minimax-h3-omni', 'up_legacy_1', 'running', '[{"reservationId":"rsv_leg_1","feeKind":"video_base","weightedMs":30000,"phase":"reserved"}]', '{}', NULL, NULL, 1700000000000, 1700000000000);
INSERT INTO idempotency_records VALUES ('tenant_alpha', 'batch', 'idem_legacy_30k', 'dig_legacy', 'batch_legacy_1', 1700000000000);
INSERT INTO execution_intent_records VALUES ('tenant_alpha', 'intent_legacy', 'dig_legacy', 'batch_legacy_1', 1700000000000);
INSERT INTO quota_ledger VALUES ('led_leg_1', 'tenant_alpha', 'batch_legacy_1', 'job_legacy_1', 'rsv_leg_1', 'video_base', 'reserved', 30000, '旧库在途预占', 1700000000000);
INSERT INTO merge_jobs VALUES ('merge_legacy_1', 'tenant_alpha', 'proj_leg', 'succeeded', '["art_old_1","art_old_2"]', 'art_old_bgm', 'art_old_out', 1700000000000);
