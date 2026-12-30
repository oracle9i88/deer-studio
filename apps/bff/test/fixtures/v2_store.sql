-- Real v2 BFF database written by the 2026-12-28 client snapshot (before Deer Studio became free).
-- Used by store_migration.test.ts to prove the v3 upgrade keeps work and drops all money tables.
PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE ledger_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
INSERT INTO ledger_meta VALUES('instance_id','bff_ledger_5a2128ec77084f');
CREATE TABLE tenants (
          tenant_id TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          quota_weighted_ms INTEGER NOT NULL CHECK (quota_weighted_ms >= 0),
          reserved_weighted_ms INTEGER NOT NULL DEFAULT 0 CHECK (reserved_weighted_ms >= 0),
          settled_weighted_ms INTEGER NOT NULL DEFAULT 0 CHECK (settled_weighted_ms >= 0)
        );
INSERT INTO tenants VALUES('tenant_alpha','内测客户 A（500 支）',15000000,0,67500);
INSERT INTO tenants VALUES('tenant_beta','内测客户 B（30 支）',900000,30000,0);
CREATE TABLE quotes (
          quote_id TEXT PRIMARY KEY,
          quote_token TEXT NOT NULL UNIQUE,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          project_id TEXT NOT NULL,
          content_revision INTEGER NOT NULL,
          price_version TEXT NOT NULL,
          total_weighted_ms INTEGER NOT NULL,
          quote_batch_watermark INTEGER NOT NULL DEFAULT 0,
          expires_at INTEGER NOT NULL,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
INSERT INTO quotes VALUES('qt_61c3aaa2e0f7f43d','qtok_a0158f2c3e59395f','tenant_alpha','deer_demo_alpha',1,'2026-12-26.v1.7-integer-wms',67500,0,1767000600000,'{"quoteId":"qt_61c3aaa2e0f7f43d","tenantId":"tenant_alpha","projectId":"deer_demo_alpha","contentRevision":1,"priceVersion":"2026-12-26.v1.7-integer-wms","items":[{"nodeId":"alpha_n_vid1","nodeAlias":"vid_1to2","nodeTitle":"视频段 1 · 镜 1→2","op":"video","requestedRoute":"fast","resolvedRoute":"omni","resolvedModel":"minimax-h3-omni","routeChanged":true,"routeChangeReason":"已接入首尾帧，自动切换为 omni 全能通道（6.0×）","inputDigest":"4a69aef286a36dcd","durationSec":5,"aspectRatio":"16:9","baseWeightedMs":30000,"enhanceWeightedMs":0,"totalWeightedMs":30000,"feeBreakdown":[{"feeKind":"video_base","label":"omni 视频 5s (1080p 16:9)","weightedMs":30000}]},{"nodeId":"alpha_n_vid2","nodeAlias":"vid_2to3","nodeTitle":"视频段 2 · 镜 2→3","op":"video","requestedRoute":"omni","resolvedRoute":"omni","resolvedModel":"minimax-h3-omni","routeChanged":false,"inputDigest":"6e02f5e45e899cdc","durationSec":5,"aspectRatio":"16:9","baseWeightedMs":30000,"enhanceWeightedMs":7500,"totalWeightedMs":37500,"feeBreakdown":[{"feeKind":"video_base","label":"omni 视频 5s (1080p 16:9)","weightedMs":30000},{"feeKind":"enhance","label":"内联 SeedVR2-7B-Sharp (4k)","weightedMs":7500}]}],"totalWeightedMs":67500,"displayUnits":"2.25","createdAt":1767000000000,"expiresAt":1767000600000,"quoteToken":"qtok_a0158f2c3e59395f"}',1767000000000);
INSERT INTO quotes VALUES('qt_36592ec426f6f8f7','qtok_61fa08c94b280f51','tenant_beta','deer_demo_beta',1,'2026-12-26.v1.7-integer-wms',30000,1,1767000600100,'{"quoteId":"qt_36592ec426f6f8f7","tenantId":"tenant_beta","projectId":"deer_demo_beta","contentRevision":1,"priceVersion":"2026-12-26.v1.7-integer-wms","items":[{"nodeId":"beta_n_vid3","nodeAlias":"vid_3to4","nodeTitle":"视频段 3 · 镜 3→4","op":"video","requestedRoute":"omni","resolvedRoute":"omni","resolvedModel":"minimax-h3-omni","routeChanged":false,"inputDigest":"6d8e11c5f1b54b1d","durationSec":5,"aspectRatio":"16:9","baseWeightedMs":30000,"enhanceWeightedMs":0,"totalWeightedMs":30000,"feeBreakdown":[{"feeKind":"video_base","label":"omni 视频 5s (1080p 16:9)","weightedMs":30000}]}],"totalWeightedMs":30000,"displayUnits":"1.00","createdAt":1767000000100,"expiresAt":1767000600100,"quoteToken":"qtok_61fa08c94b280f51"}',1767000000100);
CREATE TABLE approvals (
          approval_id TEXT PRIMARY KEY,
          execution_intent_id TEXT NOT NULL,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          project_id TEXT NOT NULL,
          content_revision INTEGER NOT NULL,
          price_version TEXT NOT NULL,
          quote_id TEXT NOT NULL REFERENCES quotes(quote_id),
          quote_token TEXT NOT NULL,
          quote_created_at INTEGER NOT NULL DEFAULT 0,
          quote_batch_watermark INTEGER NOT NULL DEFAULT 0,
          total_weighted_ms INTEGER NOT NULL,
          max_weighted_ms INTEGER NOT NULL,
          item_digests_json TEXT NOT NULL,
          item_routes_json TEXT NOT NULL,
          expires_at INTEGER NOT NULL,
          consumed INTEGER NOT NULL DEFAULT 0 CHECK (consumed IN (0, 1)),
          created_at INTEGER NOT NULL
        );
INSERT INTO approvals VALUES('apr_393e74043f4048','intent_done','tenant_alpha','deer_demo_alpha',1,'2026-12-26.v1.7-integer-wms','qt_61c3aaa2e0f7f43d','qtok_a0158f2c3e59395f',1767000000000,0,67500,67500,'{"alpha_n_vid1":"4a69aef286a36dcd","alpha_n_vid2":"6e02f5e45e899cdc"}','{"alpha_n_vid1":"omni","alpha_n_vid2":"omni"}',1767000600000,1,1767000000001);
INSERT INTO approvals VALUES('apr_c83b8a9b5a9441','intent_inflight','tenant_beta','deer_demo_beta',1,'2026-12-26.v1.7-integer-wms','qt_36592ec426f6f8f7','qtok_61fa08c94b280f51',1767000000100,1,30000,30000,'{"beta_n_vid3":"6d8e11c5f1b54b1d"}','{"beta_n_vid3":"omni"}',1767000600100,1,1767000000101);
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
          complete_at INTEGER,
          created_at INTEGER NOT NULL
        );
INSERT INTO batches VALUES('batch_df664089a1a042','apr_393e74043f4048','intent_done','tenant_alpha','deer_demo_alpha','idem_done','fcbeb6b837fdaf5b','2026-12-26.v1.7-integer-wms','normal',NULL,1767000000002);
INSERT INTO batches VALUES('batch_b1508c9f5f134f','apr_c83b8a9b5a9441','intent_inflight','tenant_beta','deer_demo_beta','idem_inflight','286a59198a7d6f8a','2026-12-26.v1.7-integer-wms','normal',NULL,1767000000102);
CREATE TABLE jobs (
          job_id TEXT PRIMARY KEY,
          batch_id TEXT NOT NULL REFERENCES batches(batch_id),
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          node_id TEXT NOT NULL,
          node_alias TEXT NOT NULL,
          op TEXT NOT NULL,
          resolved_route TEXT NOT NULL,
          resolved_model TEXT NOT NULL,
          input_digest TEXT,
          source_artifact_id TEXT,
          duration_sec REAL,
          aspect_ratio TEXT,
          merge_job_id TEXT,
          upstream_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
          reservations_json TEXT NOT NULL,
          artifact_ids_json TEXT NOT NULL DEFAULT '{}',
          preview_urls_json TEXT,
          error_text TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
INSERT INTO jobs VALUES('job_1a17bc6449d849','batch_df664089a1a042','tenant_alpha','alpha_n_vid1','vid_1to2','video','omni','minimax-h3-omni','4a69aef286a36dcd',NULL,5.0,'16:9',NULL,'up_omni_9e2fff99','succeeded','[{"reservationId":"rsv_gen_64165f5d4c4944","feeKind":"video_base","weightedMs":30000,"phase":"settled","settledAt":1767000000010}]','{"orig":"art_orig_7ef9e9188ca444"}','{"orig":"/samples/ab_orig_draft.jpg"}',NULL,1767000000002,1767000000010);
INSERT INTO jobs VALUES('job_78b15f9d5c5341','batch_df664089a1a042','tenant_alpha','alpha_n_vid2','vid_2to3','video','omni','minimax-h3-omni','6e02f5e45e899cdc',NULL,5.0,'16:9',NULL,'up_omni_fe9851f3','succeeded','[{"reservationId":"rsv_gen_f888b969241643","feeKind":"video_base","weightedMs":30000,"phase":"settled","settledAt":1767000000010},{"reservationId":"rsv_enh_3f7fa8d7682048","feeKind":"enhance","weightedMs":7500,"phase":"settled","settledAt":1767000000010}]','{"orig":"art_orig_57359bb0e7094d","enhanced":"art_enh_3ecdbe26eab543"}','{"orig":"/samples/ab_orig_draft.jpg","enhanced":"/samples/ab_enhanced_7b.jpg"}',NULL,1767000000002,1767000000010);
INSERT INTO jobs VALUES('job_fb463679972f4f','batch_b1508c9f5f134f','tenant_beta','beta_n_vid3','vid_3to4','video','omni','minimax-h3-omni','6d8e11c5f1b54b1d',NULL,5.0,'16:9',NULL,'up_omni_0fe305df','running','[{"reservationId":"rsv_gen_774900df77cc49","feeKind":"video_base","weightedMs":30000,"phase":"reserved"}]','{}',NULL,NULL,1767000000102,1767000000102);
CREATE TABLE idempotency_records (
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          op TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          request_digest TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (tenant_id, op, idempotency_key)
        );
INSERT INTO idempotency_records VALUES('tenant_alpha','batch','idem_done','fcbeb6b837fdaf5b','batch_df664089a1a042',1767000000002);
INSERT INTO idempotency_records VALUES('tenant_beta','batch','idem_inflight','286a59198a7d6f8a','batch_b1508c9f5f134f',1767000000102);
CREATE TABLE execution_intent_records (
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          op TEXT NOT NULL,
          execution_intent_id TEXT NOT NULL,
          request_digest TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (tenant_id, op, execution_intent_id)
        );
INSERT INTO execution_intent_records VALUES('tenant_alpha','batch','intent_done','fcbeb6b837fdaf5b','batch_df664089a1a042',1767000000002);
INSERT INTO execution_intent_records VALUES('tenant_beta','batch','intent_inflight','286a59198a7d6f8a','batch_b1508c9f5f134f',1767000000102);
CREATE TABLE quota_ledger (
          entry_id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          batch_id TEXT NOT NULL,
          job_id TEXT NOT NULL,
          reservation_id TEXT NOT NULL,
          fee_kind TEXT NOT NULL CHECK (fee_kind IN ('image', 'video_base', 'enhance', 'merge')),
          phase TEXT NOT NULL CHECK (phase IN ('reserved', 'settled', 'released')),
          weighted_ms INTEGER NOT NULL CHECK (weighted_ms >= 0),
          reason TEXT NOT NULL,
          at INTEGER NOT NULL
        );
INSERT INTO quota_ledger VALUES('led_e455c63d3f0748','tenant_alpha','batch_df664089a1a042','job_1a17bc6449d849','rsv_gen_64165f5d4c4944','video_base','reserved',30000,'预占 · 视频段 1 · 镜 1→2 · omni 视频 5s (1080p 16:9)',1767000000002);
INSERT INTO quota_ledger VALUES('led_b97a908f068d46','tenant_alpha','batch_df664089a1a042','job_78b15f9d5c5341','rsv_gen_f888b969241643','video_base','reserved',30000,'预占 · 视频段 2 · 镜 2→3 · omni 视频 5s (1080p 16:9)',1767000000002);
INSERT INTO quota_ledger VALUES('led_6d6c04465aee47','tenant_alpha','batch_df664089a1a042','job_78b15f9d5c5341','rsv_enh_3f7fa8d7682048','enhance','reserved',7500,'预占 · 视频段 2 · 镜 2→3 · 内联 SeedVR2-7B-Sharp (4k)',1767000000002);
INSERT INTO quota_ledger VALUES('led_46ef3a23b2bf4c','tenant_alpha','batch_df664089a1a042','job_1a17bc6449d849','rsv_gen_64165f5d4c4944','video_base','settled',30000,'结算 · vid_1to2 原片已落盘',1767000000010);
INSERT INTO quota_ledger VALUES('led_de8ef1c6904d47','tenant_alpha','batch_df664089a1a042','job_78b15f9d5c5341','rsv_gen_f888b969241643','video_base','settled',30000,'结算 · vid_2to3 原片已落盘',1767000000010);
INSERT INTO quota_ledger VALUES('led_7b2ae83eeb0542','tenant_alpha','batch_df664089a1a042','job_78b15f9d5c5341','rsv_enh_3f7fa8d7682048','enhance','settled',7500,'结算 · vid_2to3 精修完成',1767000000010);
INSERT INTO quota_ledger VALUES('led_e859e98a11b84d','tenant_beta','batch_b1508c9f5f134f','job_fb463679972f4f','rsv_gen_774900df77cc49','video_base','reserved',30000,'预占 · 视频段 3 · 镜 3→4 · omni 视频 5s (1080p 16:9)',1767000000102);
CREATE TABLE artifact_owners (
          artifact_id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          media_kind TEXT NOT NULL CHECK (media_kind IN ('image', 'video', 'audio')),
          variant TEXT NOT NULL DEFAULT 'orig',
          duration_sec REAL,
          aspect_ratio TEXT,
          source_node_id TEXT,
          label TEXT NOT NULL,
          url TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
INSERT INTO artifact_owners VALUES('art_orig_7ef9e9188ca444','tenant_alpha','video','orig',5.0,'16:9','alpha_n_vid1','vid_1to2 原片','/samples/ab_orig_draft.jpg',1767000000010);
INSERT INTO artifact_owners VALUES('art_orig_57359bb0e7094d','tenant_alpha','video','orig',5.0,'16:9','alpha_n_vid2','vid_2to3 原片','/samples/ab_orig_draft.jpg',1767000000010);
INSERT INTO artifact_owners VALUES('art_enh_3ecdbe26eab543','tenant_alpha','video','enhanced',5.0,'16:9','alpha_n_vid2','vid_2to3 精修','/samples/ab_enhanced_7b.jpg',1767000000010);
INSERT INTO artifact_owners VALUES('art_live_vid_1','tenant_alpha','video','orig',5.0,'16:9','alpha_n_vid1','live clip','/api/artifacts/art_live_vid_1/content',1767000000200);
CREATE TABLE merge_jobs (
          merge_job_id TEXT PRIMARY KEY,
          tenant_id TEXT NOT NULL REFERENCES tenants(tenant_id),
          project_id TEXT NOT NULL,
          batch_id TEXT,
          job_id TEXT,
          idempotency_key TEXT NOT NULL,
          execution_intent_id TEXT NOT NULL,
          request_digest TEXT NOT NULL,
          target_fps INTEGER NOT NULL DEFAULT 24,
          status TEXT NOT NULL,
          clips_json TEXT NOT NULL,
          audio_track_json TEXT,
          output_artifact_id TEXT NOT NULL,
          output_preview_url TEXT NOT NULL,
          is_offline_sample INTEGER NOT NULL DEFAULT 1,
          legacy INTEGER NOT NULL DEFAULT 0,
          legacy_clip_artifact_ids_json TEXT,
          created_at INTEGER NOT NULL
        );
CREATE UNIQUE INDEX one_reservation_per_id
          ON quota_ledger(reservation_id)
          WHERE phase = 'reserved';
CREATE UNIQUE INDEX one_outcome_per_reservation
          ON quota_ledger(reservation_id)
          WHERE phase IN ('settled', 'released');
COMMIT;
PRAGMA user_version = 2;
