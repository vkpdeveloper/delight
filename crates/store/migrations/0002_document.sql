-- The whole project in one file. Records are stored as the JSON of their
-- `delight-protocol` type in `body`, next to the columns that queries and
-- indexes need. The runtime is the only writer.
--
-- Foreign keys are deferred, so one commit can insert a child before its
-- parent and is checked as a whole when it commits.

CREATE TABLE migration_history (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  -- File name only, never a host path.
  backup_name TEXT
);

-- Project metadata and the revision counters.
CREATE TABLE project (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 0,
  document_revision INTEGER NOT NULL DEFAULT 0,
  library_revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Document.

CREATE TABLE pages (
  id TEXT PRIMARY KEY,
  ord TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX pages_ord ON pages (ord);

CREATE TABLE artboards (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES pages (id) DEFERRABLE INITIALLY DEFERRED,
  ord TEXT NOT NULL,
  revision INTEGER NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX artboards_page ON artboards (page_id, ord);

CREATE TABLE nodes (
  id TEXT PRIMARY KEY,
  artboard_id TEXT NOT NULL REFERENCES artboards (id) DEFERRABLE INITIALLY DEFERRED,
  -- NULL for a direct child of the artboard.
  parent_id TEXT REFERENCES nodes (id) DEFERRABLE INITIALLY DEFERRED,
  ord TEXT NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL
);
-- Top-level children of an artboard, in order.
CREATE INDEX nodes_artboard ON nodes (artboard_id, parent_id, ord);
-- Children of a node, in order. Subtree reads walk this index.
CREATE INDEX nodes_parent ON nodes (parent_id, ord);

-- Library.

CREATE TABLE collections (
  id TEXT PRIMARY KEY,
  ord TEXT NOT NULL,
  body TEXT NOT NULL
);

CREATE TABLE modes (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES collections (id) DEFERRABLE INITIALLY DEFERRED,
  name TEXT NOT NULL,
  position INTEGER NOT NULL
);
CREATE INDEX modes_collection ON modes (collection_id, position);

CREATE TABLE variables (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES collections (id) DEFERRABLE INITIALLY DEFERRED,
  name TEXT NOT NULL,
  revision INTEGER NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX variables_collection ON variables (collection_id, name);
CREATE INDEX variables_name ON variables (name);

CREATE TABLE components (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  revision INTEGER NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX components_name ON components (name);

-- Asset and font content, deduplicated by content hash. Kept while a live
-- asset or a checkpoint refers to it.
CREATE TABLE blobs (
  sha256 TEXT PRIMARY KEY,
  bytes INTEGER NOT NULL,
  data BLOB NOT NULL
);

CREATE TABLE assets (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  -- 1 when the content is in `blobs`. Restricted, unknown-licence and
  -- missing fonts are 0 and fall back to `fallbackFamily`.
  embedded INTEGER NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX assets_sha256 ON assets (sha256);

-- What each node, variable and component refers to: variables (token
-- bindings and aliases), components (instances, allowed slot components) and
-- assets. Answers "where is this used".
CREATE TABLE refs (
  owner_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  owner_kind TEXT NOT NULL,
  PRIMARY KEY (owner_id, target_id)
) WITHOUT ROWID;
CREATE INDEX refs_target ON refs (target_id);

CREATE TRIGGER nodes_refs_delete AFTER DELETE ON nodes BEGIN
  DELETE FROM refs WHERE owner_id = old.id;
END;
CREATE TRIGGER variables_refs_delete AFTER DELETE ON variables BEGIN
  DELETE FROM refs WHERE owner_id = old.id;
END;
CREATE TRIGGER components_refs_delete AFTER DELETE ON components BEGIN
  DELETE FROM refs WHERE owner_id = old.id;
END;

-- Rules and review.

CREATE TABLE policy (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enforcement TEXT NOT NULL
);
INSERT INTO policy (singleton, enforcement) VALUES (1, 'guided');

CREATE TABLE rules (
  rule TEXT PRIMARY KEY,
  position INTEGER NOT NULL,
  body TEXT NOT NULL
);

CREATE TABLE exceptions (
  id TEXT PRIMARY KEY,
  rule TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX exceptions_rule ON exceptions (rule);

CREATE TABLE issues (
  id TEXT PRIMARY KEY,
  artboard_id TEXT,
  status TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX issues_artboard ON issues (artboard_id, status);

-- Attribution and history.

-- Every actor that ever wrote, as it was. An agent that redeclares its model
-- or effort gets a new actor ID, so a row never changes meaning.
CREATE TABLE actors (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  body TEXT NOT NULL
);

CREATE TABLE history (
  sequence INTEGER PRIMARY KEY,
  operation_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  body TEXT NOT NULL
);
CREATE INDEX history_actor ON history (actor_id, sequence);
CREATE INDEX history_operation ON history (operation_id);

-- One receipt per committed operation ID, stored in the same transaction as
-- the changes it acknowledges.
CREATE TABLE receipts (
  operation_id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  committed_at TEXT NOT NULL,
  result TEXT NOT NULL
);

-- Versions.

-- Immutable, content-addressed pieces of checkpoints: one artboard with its
-- nodes, one library record, the page list, the policy, or a manifest.
CREATE TABLE snapshots (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  data BLOB NOT NULL
);

CREATE TABLE checkpoints (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  manifest TEXT NOT NULL,
  created_at TEXT NOT NULL,
  body TEXT NOT NULL
);

-- Every snapshot and blob a checkpoint keeps alive.
CREATE TABLE checkpoint_refs (
  checkpoint_id TEXT NOT NULL REFERENCES checkpoints (id) DEFERRABLE INITIALLY DEFERRED,
  kind TEXT NOT NULL,
  hash TEXT NOT NULL,
  PRIMARY KEY (checkpoint_id, kind, hash)
) WITHOUT ROWID;
CREATE INDEX checkpoint_refs_hash ON checkpoint_refs (hash, kind);

-- The snapshot of each artboard as it is now, cleared by any commit that
-- touches the artboard or its nodes, so a checkpoint only rereads changed
-- artboards.
CREATE TABLE artboard_snapshot_cache (
  artboard_id TEXT PRIMARY KEY,
  hash TEXT NOT NULL
);
