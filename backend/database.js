const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, 'monitor.db');

let db;

async function getDb() {
  if (db) return db;

  const SQL = await initSqlJs();

  if (fs.existsSync(DB_PATH)) {
    const buffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(buffer);
  } else {
    db = new SQL.Database();
  }

  db.run('PRAGMA journal_mode = WAL');
  db.run('PRAGMA foreign_keys = ON');

  // Parents
  db.run(`
    CREATE TABLE IF NOT EXISTS parents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Devices
  db.run(`
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      platform TEXT NOT NULL CHECK(platform IN ('android', 'ios')),
      api_key TEXT UNIQUE NOT NULL,
      registered_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Call Logs
  db.run(`
    CREATE TABLE IF NOT EXISTS call_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      phone_number TEXT,
      contact_name TEXT,
      call_type TEXT CHECK(call_type IN ('incoming', 'outgoing', 'missed')),
      duration INTEGER DEFAULT 0,
      timestamp DATETIME NOT NULL,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  // SMS Logs
  db.run(`
    CREATE TABLE IF NOT EXISTS sms_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      phone_number TEXT,
      contact_name TEXT,
      message_type TEXT CHECK(message_type IN ('incoming', 'outgoing')),
      body TEXT,
      timestamp DATETIME NOT NULL,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  // App Notifications
  db.run(`
    CREATE TABLE IF NOT EXISTS app_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      app_name TEXT NOT NULL,
      app_package TEXT,
      title TEXT,
      content TEXT,
      sender TEXT,
      timestamp DATETIME NOT NULL,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  // Location Logs
  db.run(`
    CREATE TABLE IF NOT EXISTS location_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      accuracy REAL,
      timestamp DATETIME NOT NULL,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  // Screen Time
  db.run(`
    CREATE TABLE IF NOT EXISTS screen_time (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      app_name TEXT NOT NULL,
      app_package TEXT,
      usage_minutes INTEGER NOT NULL DEFAULT 0,
      date TEXT NOT NULL,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  // App Installs
  db.run(`
    CREATE TABLE IF NOT EXISTS app_installs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      app_name TEXT NOT NULL,
      app_package TEXT,
      installed_at DATETIME NOT NULL,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  // Geofences
  db.run(`
    CREATE TABLE IF NOT EXISTS geofences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      radius_meters REAL NOT NULL,
      device_id TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  // Geofence Events
  db.run(`
    CREATE TABLE IF NOT EXISTS geofence_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      geofence_id INTEGER NOT NULL,
      event_type TEXT NOT NULL CHECK(event_type IN ('enter', 'exit')),
      timestamp DATETIME NOT NULL,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id),
      FOREIGN KEY (geofence_id) REFERENCES geofences(id)
    )
  `);

  // Contact Stats
  db.run(`
    CREATE TABLE IF NOT EXISTS contact_stats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      contact_name TEXT,
      phone_number TEXT,
      call_count INTEGER NOT NULL DEFAULT 0,
      sms_count INTEGER NOT NULL DEFAULT 0,
      last_contact DATETIME,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  // Browsing History
  db.run(`
    CREATE TABLE IF NOT EXISTS browsing_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      url TEXT NOT NULL,
      title TEXT,
      browser TEXT,
      timestamp DATETIME NOT NULL,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  // Screenshots
  db.run(`
    CREATE TABLE IF NOT EXISTS screenshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      image_data BLOB NOT NULL,
      timestamp DATETIME NOT NULL,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS screenshot_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      requested_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      fulfilled INTEGER DEFAULT 0,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  // Camera Captures
  db.run(`
    CREATE TABLE IF NOT EXISTS camera_captures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      image_data BLOB NOT NULL,
      camera_type TEXT DEFAULT 'back',
      timestamp DATETIME NOT NULL,
      synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS camera_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      camera_type TEXT DEFAULT 'back',
      requested_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      fulfilled INTEGER DEFAULT 0,
      FOREIGN KEY (device_id) REFERENCES devices(id)
    )
  `);

  // Indexes
  db.run('CREATE INDEX IF NOT EXISTS idx_calls_device ON call_logs(device_id, timestamp)');
  db.run('CREATE INDEX IF NOT EXISTS idx_sms_device ON sms_logs(device_id, timestamp)');
  db.run('CREATE INDEX IF NOT EXISTS idx_notif_device ON app_notifications(device_id, timestamp)');
  db.run('CREATE INDEX IF NOT EXISTS idx_notif_app ON app_notifications(device_id, app_name)');
  db.run('CREATE INDEX IF NOT EXISTS idx_location_device ON location_logs(device_id, timestamp)');
  db.run('CREATE INDEX IF NOT EXISTS idx_screentime_device ON screen_time(device_id, date)');
  db.run('CREATE INDEX IF NOT EXISTS idx_appinstalls_device ON app_installs(device_id, installed_at)');
  db.run('CREATE INDEX IF NOT EXISTS idx_geofences_device ON geofences(device_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_geofence_events_device ON geofence_events(device_id, timestamp)');
  db.run('CREATE INDEX IF NOT EXISTS idx_contact_stats_device ON contact_stats(device_id)');
  db.run('CREATE INDEX IF NOT EXISTS idx_browsing_device ON browsing_history(device_id, timestamp)');
  db.run('CREATE INDEX IF NOT EXISTS idx_screenshots_device ON screenshots(device_id, timestamp)');
  db.run('CREATE INDEX IF NOT EXISTS idx_camera_device ON camera_captures(device_id, timestamp)');

  saveDb();
  return db;
}

function saveDb() {
  if (!db) return;
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function queryOne(sql, params = []) {
  const rows = queryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

function run(sql, params = []) {
  db.run(sql, params);
  saveDb();
}

module.exports = { getDb, saveDb, queryAll, queryOne, run };
