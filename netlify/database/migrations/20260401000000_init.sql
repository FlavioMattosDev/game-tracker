-- GameVault initial schema for Netlify Database (Postgres)
-- Applied automatically by Netlify on deploy; locally run:
--   npx netlify-cli database migrations apply

CREATE TABLE IF NOT EXISTS games (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'playing'
    CHECK (status IN ('playing', 'completed', 'wishlist', 'paused', 'dropped')),
  rating SMALLINT NOT NULL DEFAULT 0
    CHECK (rating >= 0 AND rating <= 5),
  hours REAL NOT NULL DEFAULT 0
    CHECK (hours >= 0),
  color_idx SMALLINT NOT NULL DEFAULT 0
    CHECK (color_idx >= 0 AND color_idx <= 7),
  notes TEXT NOT NULL DEFAULT '',
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  date_start TEXT
    CHECK (date_start IS NULL OR date_start ~ '^\d{4}-\d{2}-\d{2}$'),
  date_end TEXT
    CHECK (date_end IS NULL OR date_end ~ '^\d{4}-\d{2}-\d{2}$'),
  cover_url TEXT,
  igdb JSONB,
  version INTEGER NOT NULL DEFAULT 1
    CHECK (version >= 1),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_games_user_created
  ON games (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_games_user_status
  ON games (user_id, status);

CREATE TABLE IF NOT EXISTS user_tags (
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, name_lower)
);

CREATE INDEX IF NOT EXISTS idx_user_tags_user_created
  ON user_tags (user_id, created_at ASC);

CREATE TABLE IF NOT EXISTS lists (
  user_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#00FF94',
  version INTEGER NOT NULL DEFAULT 1
    CHECK (version >= 1),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, id)
);

CREATE INDEX IF NOT EXISTS idx_lists_user_created
  ON lists (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS list_entries (
  user_id TEXT NOT NULL,
  list_id TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  source TEXT NOT NULL
    CHECK (source IN ('library', 'igdb')),
  game_id TEXT,
  igdb_id BIGINT,
  igdb_data JSONB,
  title TEXT,
  cover_url TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  added_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, list_id, entry_key),
  FOREIGN KEY (user_id, list_id) REFERENCES lists (user_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_list_entries_list_order
  ON list_entries (user_id, list_id, position ASC, added_at ASC);

CREATE TABLE IF NOT EXISTS user_meta (
  user_id TEXT PRIMARY KEY,
  seeded BOOLEAN NOT NULL DEFAULT FALSE,
  annual_goal INTEGER NOT NULL DEFAULT 0
    CHECK (annual_goal >= 0),
  annual_goal_year INTEGER,
  theme TEXT NOT NULL DEFAULT 'dark'
    CHECK (theme IN ('dark', 'light')),
  migrated_from_local_at TEXT,
  passport_name TEXT,
  updated_at BIGINT NOT NULL
);
