-- FamilyCard Next-Stage Horizontal Scaling Schema for Cloudflare D1 (SQLite)
-- Provision with: wrangler d1 create familycard-db && wrangler d1 execute familycard-db --file=cloudflare/d1_schema.sql
-- Keeps R2 exclusively for binary/media blobs while moving hot indexed reads & pagination to D1
-- (Free Tier: 5,000,000 row reads/day, 100,000 row writes/day, <3ms indexed pagination, 0 CAS retries).

CREATE TABLE IF NOT EXISTS applications (
  app_id TEXT PRIMARY KEY,
  room_code TEXT NOT NULL DEFAULT 'FC-101',
  canonical_doc_number TEXT NOT NULL DEFAULT '',
  doc_type TEXT NOT NULL DEFAULT 'nid',
  applicant_name_bn TEXT NOT NULL DEFAULT '',
  applicant_name_en TEXT NOT NULL DEFAULT '',
  dob TEXT NOT NULL DEFAULT '',
  mobile_number TEXT NOT NULL DEFAULT '',
  queue_status TEXT NOT NULL DEFAULT 'queued',
  collector_name TEXT NOT NULL DEFAULT '',
  collector_id TEXT NOT NULL DEFAULT '',
  claimed_by TEXT NOT NULL DEFAULT '',
  claimed_at_ms INTEGER NOT NULL DEFAULT 0,
  submitted_at_ms INTEGER NOT NULL DEFAULT 0,
  gov_family_id TEXT NOT NULL DEFAULT '',
  fix_note TEXT NOT NULL DEFAULT '',
  readiness_pct INTEGER NOT NULL DEFAULT 0,
  member_count INTEGER NOT NULL DEFAULT 0,
  has_photos INTEGER NOT NULL DEFAULT 0,
  photo_flags TEXT NOT NULL DEFAULT '',
  media_hash TEXT NOT NULL DEFAULT '',
  village TEXT NOT NULL DEFAULT '',
  ward TEXT NOT NULL DEFAULT '',
  union_name TEXT NOT NULL DEFAULT '',
  upazila TEXT NOT NULL DEFAULT '',
  postcode TEXT NOT NULL DEFAULT '',
  lat REAL,
  lng REAL,
  plus_code TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL DEFAULT 0,
  member_docs_json TEXT NOT NULL DEFAULT '[]',
  ocr_stats_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_apps_room_status_updated
  ON applications (room_code, queue_status, updated_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_apps_room_doc
  ON applications (room_code, canonical_doc_number);

CREATE INDEX IF NOT EXISTS idx_apps_room_gov_fid
  ON applications (room_code, gov_family_id);

CREATE INDEX IF NOT EXISTS idx_apps_room_collector
  ON applications (room_code, collector_name, updated_at_ms DESC);

CREATE TABLE IF NOT EXISTS houses (
  doc_id TEXT PRIMARY KEY,
  room_code TEXT NOT NULL DEFAULT 'FC-101',
  family_id TEXT NOT NULL DEFAULT '',
  nid_number TEXT NOT NULL DEFAULT '',
  lady_name TEXT NOT NULL DEFAULT '',
  contact_phone TEXT NOT NULL DEFAULT '',
  village TEXT NOT NULL DEFAULT '',
  survey_status TEXT NOT NULL DEFAULT 'INCOMPLETE_ACTIONABLE',
  notes TEXT NOT NULL DEFAULT '',
  lat REAL,
  lng REAL,
  accuracy INTEGER,
  plus_code TEXT NOT NULL DEFAULT '',
  updated_at_ms INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_houses_room_updated
  ON houses (room_code, updated_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_houses_room_nid
  ON houses (room_code, nid_number);

CREATE TABLE IF NOT EXISTS room_versions (
  room_code TEXT PRIMARY KEY,
  sync_seq INTEGER NOT NULL DEFAULT 0,
  apps_ver INTEGER NOT NULL DEFAULT 0,
  houses_ver INTEGER NOT NULL DEFAULT 0,
  collectors_ver INTEGER NOT NULL DEFAULT 0,
  timers_ver INTEGER NOT NULL DEFAULT 0,
  updated_at_ms INTEGER NOT NULL DEFAULT 0
);
