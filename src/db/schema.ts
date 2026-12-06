import type { SQLiteDatabase } from 'expo-sqlite';

export const DB_NAME = 'localtunes.db';

/**
 * Ordered migrations. Index + 1 is the schema version stored in PRAGMA user_version.
 * Never edit a shipped migration; append a new one.
 */
const MIGRATIONS: string[] = [
  // v1 — spec section 4, plus `license` (spec 6.4), recency (6.1) and tag fields
  // (album_artist, track_no, artwork_uri) used for album grouping and cover art.
  `
  CREATE TABLE tracks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    artist      TEXT,
    album       TEXT,
    album_artist TEXT,
    track_no    INTEGER,
    duration_ms INTEGER,
    file_uri    TEXT NOT NULL UNIQUE,
    artwork_uri TEXT,
    source      TEXT NOT NULL CHECK (source IN ('imported','device','internet_archive','jamendo')),
    license     TEXT,
    mbid        TEXT,
    added_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    last_played_at INTEGER,
    play_count  INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX idx_tracks_mbid ON tracks(mbid);
  CREATE INDEX idx_tracks_artist_album ON tracks(artist, album);

  CREATE VIRTUAL TABLE tracks_fts USING fts5(
    title, artist, album,
    content='tracks', content_rowid='id',
    tokenize='unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER tracks_ai AFTER INSERT ON tracks BEGIN
    INSERT INTO tracks_fts(rowid, title, artist, album) VALUES (new.id, new.title, new.artist, new.album);
  END;
  CREATE TRIGGER tracks_ad AFTER DELETE ON tracks BEGIN
    INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album) VALUES ('delete', old.id, old.title, old.artist, old.album);
  END;
  CREATE TRIGGER tracks_au AFTER UPDATE OF title, artist, album ON tracks BEGIN
    INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album) VALUES ('delete', old.id, old.title, old.artist, old.album);
    INSERT INTO tracks_fts(rowid, title, artist, album) VALUES (new.id, new.title, new.artist, new.album);
  END;

  CREATE TABLE playlists (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
  );
  CREATE TABLE playlist_tracks (
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    track_id    INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position    INTEGER NOT NULL,
    PRIMARY KEY (playlist_id, position)
  );

  CREATE TABLE downloads (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    source      TEXT NOT NULL,
    source_id   TEXT NOT NULL,
    url         TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','downloading','paused','done','failed')),
    bytes_done  INTEGER NOT NULL DEFAULT 0,
    bytes_total INTEGER,
    attempts    INTEGER NOT NULL DEFAULT 0,
    track_id    INTEGER REFERENCES tracks(id) ON DELETE SET NULL,
    error       TEXT,
    UNIQUE (source, source_id)
  );

  CREATE TABLE mb_cache (
    key        TEXT PRIMARY KEY,
    json       TEXT NOT NULL,
    fetched_at INTEGER NOT NULL,
    ttl_s      INTEGER NOT NULL
  );

  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );
  `,

  // v2 — M2 local search + device scan.
  // - device_id: MediaStore asset id for `source = 'device'` tracks, so rescans diff by id
  //   without resolving every asset's URI.
  // - tracks_fts rebuilt with prefix indexes so short type-ahead prefixes stay fast.
  `
  ALTER TABLE tracks ADD COLUMN device_id TEXT;
  CREATE UNIQUE INDEX idx_tracks_device_id ON tracks(device_id) WHERE device_id IS NOT NULL;

  DROP TABLE tracks_fts;
  CREATE VIRTUAL TABLE tracks_fts USING fts5(
    title, artist, album,
    content='tracks', content_rowid='id',
    tokenize='unicode61 remove_diacritics 2',
    prefix='1 2 3'
  );
  INSERT INTO tracks_fts(tracks_fts) VALUES ('rebuild');
  `,

  // v3 — M3 Discover: wishlist of discovered songs and albums with no playable source
  // yet (spec 10, "Discover without audio").
  `
  CREATE TABLE wishlist (
    mbid     TEXT PRIMARY KEY,
    kind     TEXT NOT NULL CHECK (kind IN ('recording', 'release-group')),
    title    TEXT NOT NULL,
    artist   TEXT,
    added_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
  );
  `,

  // v4 — M4 downloads: the v1 table was never written to; rebuild it with what the
  // persistent queue needs (track metadata for the library insert, license, retry
  // schedule, saved pause state for resuming after a restart).
  `
  DROP TABLE downloads;
  CREATE TABLE downloads (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    source          TEXT NOT NULL,
    source_id       TEXT NOT NULL,
    url             TEXT NOT NULL,
    ext             TEXT NOT NULL,
    title           TEXT NOT NULL,
    artist          TEXT,
    album           TEXT,
    track_no        INTEGER,
    duration_ms     INTEGER,
    license         TEXT NOT NULL,
    artwork_url     TEXT,
    mbid            TEXT,
    status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','downloading','paused','done','failed')),
    bytes_done      INTEGER NOT NULL DEFAULT 0,
    bytes_total     INTEGER,
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER,
    pause_state     TEXT,
    track_id        INTEGER REFERENCES tracks(id) ON DELETE SET NULL,
    error           TEXT,
    created_at      INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    finished_at     INTEGER,
    UNIQUE (source, source_id)
  );
  CREATE INDEX idx_downloads_status ON downloads(status, created_at);
  `,

  // v5 — genre search: a genre column on tracks (and downloads, to carry the source's
  // genre into the library), and genre added to the full-text index.
  `
  ALTER TABLE tracks ADD COLUMN genre TEXT;
  ALTER TABLE downloads ADD COLUMN genre TEXT;

  DROP TRIGGER tracks_ai;
  DROP TRIGGER tracks_ad;
  DROP TRIGGER tracks_au;
  DROP TABLE tracks_fts;
  CREATE VIRTUAL TABLE tracks_fts USING fts5(
    title, artist, album, genre,
    content='tracks', content_rowid='id',
    tokenize='unicode61 remove_diacritics 2',
    prefix='1 2 3'
  );
  INSERT INTO tracks_fts(tracks_fts) VALUES ('rebuild');
  CREATE TRIGGER tracks_ai AFTER INSERT ON tracks BEGIN
    INSERT INTO tracks_fts(rowid, title, artist, album, genre) VALUES (new.id, new.title, new.artist, new.album, new.genre);
  END;
  CREATE TRIGGER tracks_ad AFTER DELETE ON tracks BEGIN
    INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album, genre) VALUES ('delete', old.id, old.title, old.artist, old.album, old.genre);
  END;
  CREATE TRIGGER tracks_au AFTER UPDATE OF title, artist, album, genre ON tracks BEGIN
    INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album, genre) VALUES ('delete', old.id, old.title, old.artist, old.album, old.genre);
    INSERT INTO tracks_fts(rowid, title, artist, album, genre) VALUES (new.id, new.title, new.artist, new.album, new.genre);
  END;
  `,

  // v6 — 1.2: ReplayGain per track (volume normalization), cached lyrics, and a queue of
  // listens waiting to be sent to ListenBrainz (denormalized so they survive deletes).
  `
  ALTER TABLE tracks ADD COLUMN replay_gain_db REAL;

  CREATE TABLE lyrics (
    track_id   INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    synced     TEXT,
    plain      TEXT,
    source     TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  );

  CREATE TABLE listens (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    listened_at INTEGER NOT NULL,
    artist      TEXT NOT NULL,
    title       TEXT NOT NULL,
    album       TEXT,
    duration_ms INTEGER,
    recording_mbid TEXT
  );
  `,

  // v7 — 1.3: listening history (one row per play, for stats by week / month / year) and
  // an "edited" flag on tracks the user corrected by hand, so tag re-reads never undo it.
  `
  ALTER TABLE tracks ADD COLUMN edited INTEGER NOT NULL DEFAULT 0;

  CREATE TABLE plays (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    track_id  INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    played_at INTEGER NOT NULL
  );
  CREATE INDEX idx_plays_played_at ON plays(played_at);
  CREATE INDEX idx_plays_track ON plays(track_id);
  `,
];

export async function migrate(db: SQLiteDatabase): Promise<void> {
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  let version = row?.user_version ?? 0;

  while (version < MIGRATIONS.length) {
    const next = version + 1;
    await db.withTransactionAsync(async () => {
      await db.execAsync(MIGRATIONS[version]);
      await db.execAsync(`PRAGMA user_version = ${next}`);
    });
    version = next;
  }
}
