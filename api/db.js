'use strict';

// Opens the SQLite database and brings the schema up to date.
// Shared by the API server and the recovery CLI, so both always see the same schema.

const Database = require('better-sqlite3');

function openDatabase(dbPath) {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // The CLI can run next to the API; wait for a lock instead of failing.
  db.pragma('busy_timeout = 5000');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      is_admin BOOLEAN DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS collections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      icon TEXT DEFAULT NULL,
      sort_order INTEGER DEFAULT 0,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      collection_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      sort_order INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      section_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      favicon TEXT DEFAULT NULL,
      sort_order INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (section_id) REFERENCES sections(id) ON DELETE CASCADE
    );
  `);

  migrate(db);
  return db;
}

function migrate(db) {
  // Add user_id column if upgrading from an older version
  const collectionColumns = db.pragma('table_info(collections)').map(col => col.name);
  if (!collectionColumns.includes('user_id')) {
    console.log('Migrating database: adding user_id to collections...');
    db.exec('ALTER TABLE collections ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE CASCADE');
  }

  const userColumns = db.pragma('table_info(users)').map(col => col.name);
  if (!userColumns.includes('preferences')) {
    console.log('Migrating database: adding preferences to users...');
    db.exec("ALTER TABLE users ADD COLUMN preferences TEXT DEFAULT '{}'");
  }
  // 1 = the user must choose a new password before doing anything else
  if (!userColumns.includes('must_change_password')) {
    console.log('Migrating database: adding must_change_password to users...');
    db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0');
  }
  // Raised on every password change or reset; tokens carrying an older value stop working
  if (!userColumns.includes('token_version')) {
    console.log('Migrating database: adding token_version to users...');
    db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0');
  }
}

module.exports = { openDatabase };
