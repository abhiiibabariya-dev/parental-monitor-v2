const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const path = require('path');
const { getDb, queryAll, queryOne, run, saveDb } = require('./database');

const app = express();
const PORT = process.env.PORT || 3000;

// Persist JWT secret so tokens survive server restarts
const JWT_SECRET_PATH = path.join(__dirname, '.jwt_secret');
const JWT_SECRET = process.env.JWT_SECRET || (() => {
  try { return fs.readFileSync(JWT_SECRET_PATH, 'utf8'); } catch {
    const secret = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(JWT_SECRET_PATH, secret);
    return secret;
  }
})();

app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, '..', 'dashboard')));

// Wrap route handlers to catch errors and return JSON instead of HTML
const wrap = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(err => {
    console.error(`Error in ${req.method} ${req.path}:`, err);
    if (!res.headersSent) res.status(500).json({ error: err.message || 'Internal server error' });
  });
};

// ─── Haversine distance helper (returns meters) ───
function haversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// ─── Middleware: Authenticate device by API key ───
function authDevice(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) return res.status(401).json({ error: 'Missing API key' });
  const device = queryOne('SELECT * FROM devices WHERE api_key = ?', [apiKey]);
  if (!device) return res.status(401).json({ error: 'Invalid API key' });
  req.device = device;
  next();
}

// ─── Middleware: Authenticate parent by JWT ───
function authParent(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Missing token' });
  try {
    req.parent = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

// ═══════════════════════════════════════════
// PARENT AUTH ROUTES
// ═══════════════════════════════════════════

app.post('/api/auth/register', wrap(async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  const existing = queryOne('SELECT id FROM parents WHERE username = ?', [username]);
  if (existing) return res.status(409).json({ error: 'Username already exists' });
  const hash = await bcrypt.hash(password, 10);
  run('INSERT INTO parents (username, password_hash) VALUES (?, ?)', [username, hash]);
  res.json({ message: 'Registered successfully' });
}));

app.post('/api/auth/login', wrap(async (req, res) => {
  const { username, password } = req.body;
  const parent = queryOne('SELECT * FROM parents WHERE username = ?', [username]);
  if (!parent) return res.status(401).json({ error: 'Invalid credentials' });
  const valid = await bcrypt.compare(password, parent.password_hash);
  if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
  const token = jwt.sign({ id: parent.id, username: parent.username }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, username: parent.username });
}));

// ═══════════════════════════════════════════
// DEVICE MANAGEMENT
// ═══════════════════════════════════════════

app.post('/api/devices/register', authParent, wrap((req, res) => {
  const { name, platform } = req.body;
  if (!name || !platform) return res.status(400).json({ error: 'Name and platform required' });
  const id = crypto.randomUUID();
  const apiKey = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO devices (id, name, platform, api_key) VALUES (?, ?, ?, ?)', [id, name, platform, apiKey]);
  res.json({ id, name, platform, apiKey });
}));

app.get('/api/devices', authParent, wrap((req, res) => {
  const devices = queryAll('SELECT id, name, platform, registered_at FROM devices');
  res.json(devices);
}));

app.delete('/api/devices/:id', authParent, wrap((req, res) => {
  run('DELETE FROM devices WHERE id = ?', [req.params.id]);
  res.json({ message: 'Device removed' });
}));

// ═══════════════════════════════════════════
// BATCH SYNC (single request for all data types)
// ═══════════════════════════════════════════

app.post('/api/sync/batch', authDevice, wrap((req, res) => {
  const result = {};
  const deviceId = req.device.id;

  // Calls
  if (req.body.calls && Array.isArray(req.body.calls) && req.body.calls.length > 0) {
    for (const c of req.body.calls) {
      run('INSERT INTO call_logs (device_id, phone_number, contact_name, call_type, duration, timestamp) VALUES (?, ?, ?, ?, ?, ?)',
        [deviceId, c.phone_number, c.contact_name, c.call_type, c.duration || 0, c.timestamp]);
    }
    result.calls = req.body.calls.length;
  }

  // SMS
  if (req.body.messages && Array.isArray(req.body.messages) && req.body.messages.length > 0) {
    for (const m of req.body.messages) {
      run('INSERT INTO sms_logs (device_id, phone_number, contact_name, message_type, body, timestamp) VALUES (?, ?, ?, ?, ?, ?)',
        [deviceId, m.phone_number, m.contact_name, m.message_type, m.body, m.timestamp]);
    }
    result.messages = req.body.messages.length;
  }

  // Notifications
  if (req.body.notifications && Array.isArray(req.body.notifications) && req.body.notifications.length > 0) {
    for (const n of req.body.notifications) {
      run('INSERT INTO app_notifications (device_id, app_name, app_package, title, content, sender, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [deviceId, n.app_name, n.app_package, n.title, n.content, n.sender, n.timestamp]);
    }
    result.notifications = req.body.notifications.length;
  }

  // Location
  if (req.body.location && req.body.location.latitude != null && req.body.location.longitude != null) {
    const loc = req.body.location;
    const ts = loc.timestamp || new Date().toISOString();
    run('INSERT INTO location_logs (device_id, latitude, longitude, accuracy, timestamp) VALUES (?, ?, ?, ?, ?)',
      [deviceId, loc.latitude, loc.longitude, loc.accuracy || 0, ts]);
    // Geofence checking
    const geofences = queryAll('SELECT * FROM geofences WHERE device_id = ?', [deviceId]);
    for (const fence of geofences) {
      const dist = haversineDistance(loc.latitude, loc.longitude, fence.latitude, fence.longitude);
      const inside = dist <= fence.radius_meters;
      const lastEvent = queryOne('SELECT * FROM geofence_events WHERE device_id = ? AND geofence_id = ? ORDER BY timestamp DESC LIMIT 1', [deviceId, fence.id]);
      if (inside && (!lastEvent || lastEvent.event_type === 'exit')) {
        run('INSERT INTO geofence_events (device_id, geofence_id, event_type, timestamp) VALUES (?, ?, ?, ?)', [deviceId, fence.id, 'enter', ts]);
      } else if (!inside && lastEvent && lastEvent.event_type === 'enter') {
        run('INSERT INTO geofence_events (device_id, geofence_id, event_type, timestamp) VALUES (?, ?, ?, ?)', [deviceId, fence.id, 'exit', ts]);
      }
    }
    result.location = true;
  }

  // Screen time
  if (req.body.screentime && Array.isArray(req.body.screentime) && req.body.screentime.length > 0) {
    for (const a of req.body.screentime) {
      run('INSERT INTO screen_time (device_id, app_name, app_package, usage_minutes, date) VALUES (?, ?, ?, ?, ?)',
        [deviceId, a.app_name, a.app_package, a.usage_minutes || 0, a.date]);
    }
    result.screentime = req.body.screentime.length;
  }

  // Contacts
  if (req.body.contacts && Array.isArray(req.body.contacts) && req.body.contacts.length > 0) {
    for (const c of req.body.contacts) {
      run('INSERT INTO contact_stats (device_id, contact_name, phone_number, call_count, sms_count, last_contact) VALUES (?, ?, ?, ?, ?, ?)',
        [deviceId, c.contact_name, c.phone_number, c.call_count || 0, c.sms_count || 0, c.last_contact]);
    }
    result.contacts = req.body.contacts.length;
  }

  // Browsing
  if (req.body.browsing && Array.isArray(req.body.browsing) && req.body.browsing.length > 0) {
    for (const h of req.body.browsing) {
      run('INSERT INTO browsing_history (device_id, url, title, browser, timestamp) VALUES (?, ?, ?, ?, ?)',
        [deviceId, h.url, h.title, h.browser, h.timestamp]);
    }
    result.browsing = req.body.browsing.length;
  }

  // Check for pending screenshot/camera requests in the same call
  const pendingScreenshot = queryOne('SELECT id FROM screenshot_requests WHERE device_id = ? AND fulfilled = 0', [deviceId]);
  const pendingCamera = queryOne('SELECT id, camera_type FROM camera_requests WHERE device_id = ? AND fulfilled = 0 ORDER BY id DESC LIMIT 1', [deviceId]);

  result.screenshot_pending = !!pendingScreenshot;
  result.camera_pending = !!pendingCamera;
  if (pendingCamera) result.camera_type = pendingCamera.camera_type || 'back';

  res.json(result);
}));

// ═══════════════════════════════════════════
// DATA INGESTION (from child's device)
// ═══════════════════════════════════════════

app.post('/api/sync/calls', authDevice, wrap((req, res) => {
  const { calls } = req.body;
  if (!Array.isArray(calls)) return res.status(400).json({ error: 'calls array required' });
  for (const c of calls) {
    run(
      'INSERT INTO call_logs (device_id, phone_number, contact_name, call_type, duration, timestamp) VALUES (?, ?, ?, ?, ?, ?)',
      [req.device.id, c.phone_number, c.contact_name, c.call_type, c.duration || 0, c.timestamp]
    );
  }
  res.json({ message: `Synced ${calls.length} call logs` });
}));

app.post('/api/sync/sms', authDevice, wrap((req, res) => {
  const { messages } = req.body;
  if (!Array.isArray(messages)) return res.status(400).json({ error: 'messages array required' });
  for (const m of messages) {
    run(
      'INSERT INTO sms_logs (device_id, phone_number, contact_name, message_type, body, timestamp) VALUES (?, ?, ?, ?, ?, ?)',
      [req.device.id, m.phone_number, m.contact_name, m.message_type, m.body, m.timestamp]
    );
  }
  res.json({ message: `Synced ${messages.length} SMS logs` });
}));

app.post('/api/sync/notifications', authDevice, wrap((req, res) => {
  const { notifications } = req.body;
  if (!Array.isArray(notifications)) return res.status(400).json({ error: 'notifications array required' });
  for (const n of notifications) {
    run(
      'INSERT INTO app_notifications (device_id, app_name, app_package, title, content, sender, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [req.device.id, n.app_name, n.app_package, n.title, n.content, n.sender, n.timestamp]
    );
  }
  res.json({ message: `Synced ${notifications.length} notifications` });
}));

app.post('/api/sync/screentime', authDevice, wrap((req, res) => {
  const { apps } = req.body;
  if (!Array.isArray(apps)) return res.status(400).json({ error: 'apps array required' });
  for (const a of apps) {
    run(
      'INSERT INTO screen_time (device_id, app_name, app_package, usage_minutes, date) VALUES (?, ?, ?, ?, ?)',
      [req.device.id, a.app_name, a.app_package, a.usage_minutes || 0, a.date]
    );
  }
  res.json({ message: `Synced ${apps.length} screen time records` });
}));

app.post('/api/sync/appinstalls', authDevice, wrap((req, res) => {
  const { installs } = req.body;
  if (!Array.isArray(installs)) return res.status(400).json({ error: 'installs array required' });
  for (const i of installs) {
    run(
      'INSERT INTO app_installs (device_id, app_name, app_package, installed_at) VALUES (?, ?, ?, ?)',
      [req.device.id, i.app_name, i.app_package, i.installed_at]
    );
  }
  res.json({ message: `Synced ${installs.length} app installs` });
}));

app.post('/api/sync/contacts', authDevice, wrap((req, res) => {
  const { contacts } = req.body;
  if (!Array.isArray(contacts)) return res.status(400).json({ error: 'contacts array required' });
  for (const c of contacts) {
    run(
      'INSERT INTO contact_stats (device_id, contact_name, phone_number, call_count, sms_count, last_contact) VALUES (?, ?, ?, ?, ?, ?)',
      [req.device.id, c.contact_name, c.phone_number, c.call_count || 0, c.sms_count || 0, c.last_contact]
    );
  }
  res.json({ message: `Synced ${contacts.length} contact stats` });
}));

app.post('/api/sync/browsing', authDevice, wrap((req, res) => {
  const { history } = req.body;
  if (!Array.isArray(history)) return res.status(400).json({ error: 'history array required' });
  for (const h of history) {
    run(
      'INSERT INTO browsing_history (device_id, url, title, browser, timestamp) VALUES (?, ?, ?, ?, ?)',
      [req.device.id, h.url, h.title, h.browser, h.timestamp]
    );
  }
  res.json({ message: `Synced ${history.length} browsing history records` });
}));

app.post('/api/sync/geofence-event', authDevice, wrap((req, res) => {
  const { geofence_id, event_type, timestamp } = req.body;
  if (!geofence_id || !event_type) return res.status(400).json({ error: 'geofence_id and event_type required' });
  run(
    'INSERT INTO geofence_events (device_id, geofence_id, event_type, timestamp) VALUES (?, ?, ?, ?)',
    [req.device.id, geofence_id, event_type, timestamp || new Date().toISOString()]
  );
  res.json({ message: 'Geofence event synced' });
}));

app.post('/api/sync/location', authDevice, wrap((req, res) => {
  const { latitude, longitude, accuracy, timestamp } = req.body;
  if (latitude == null || longitude == null) return res.status(400).json({ error: 'latitude and longitude required' });
  const ts = timestamp || new Date().toISOString();
  run(
    'INSERT INTO location_logs (device_id, latitude, longitude, accuracy, timestamp) VALUES (?, ?, ?, ?, ?)',
    [req.device.id, latitude, longitude, accuracy || 0, ts]
  );

  // Geofence checking
  const geofences = queryAll('SELECT * FROM geofences WHERE device_id = ?', [req.device.id]);
  for (const fence of geofences) {
    const dist = haversineDistance(latitude, longitude, fence.latitude, fence.longitude);
    const inside = dist <= fence.radius_meters;
    const lastEvent = queryOne(
      'SELECT * FROM geofence_events WHERE device_id = ? AND geofence_id = ? ORDER BY timestamp DESC LIMIT 1',
      [req.device.id, fence.id]
    );
    if (inside && (!lastEvent || lastEvent.event_type === 'exit')) {
      run('INSERT INTO geofence_events (device_id, geofence_id, event_type, timestamp) VALUES (?, ?, ?, ?)',
        [req.device.id, fence.id, 'enter', ts]);
    } else if (!inside && lastEvent && lastEvent.event_type === 'enter') {
      run('INSERT INTO geofence_events (device_id, geofence_id, event_type, timestamp) VALUES (?, ?, ?, ?)',
        [req.device.id, fence.id, 'exit', ts]);
    }
  }
  res.json({ message: 'Location synced' });
}));

// ═══════════════════════════════════════════
// SCREENSHOT ROUTES
// ═══════════════════════════════════════════

app.post('/api/sync/screenshot', authDevice, wrap((req, res) => {
  const { image, timestamp } = req.body;
  if (!image) return res.status(400).json({ error: 'image (base64) required' });
  const imageBuffer = Buffer.from(image, 'base64');
  const ts = timestamp || new Date().toISOString();
  run('INSERT INTO screenshots (device_id, image_data, timestamp) VALUES (?, ?, ?)',
    [req.device.id, imageBuffer, ts]);
  run('UPDATE screenshot_requests SET fulfilled = 1 WHERE device_id = ? AND fulfilled = 0',
    [req.device.id]);
  // Keep only last 50
  const count = queryOne('SELECT COUNT(*) as c FROM screenshots WHERE device_id = ?', [req.device.id]).c;
  if (count > 50) {
    run(`DELETE FROM screenshots WHERE device_id = ? AND id NOT IN (
      SELECT id FROM screenshots WHERE device_id = ? ORDER BY timestamp DESC LIMIT 50)`,
      [req.device.id, req.device.id]);
  }
  res.json({ message: 'Screenshot uploaded' });
}));

app.get('/api/sync/screenshot-requests', authDevice, wrap((req, res) => {
  const pending = queryOne(
    'SELECT * FROM screenshot_requests WHERE device_id = ? AND fulfilled = 0 ORDER BY requested_at DESC LIMIT 1',
    [req.device.id]);
  res.json({ pending: !!pending });
}));

app.post('/api/screenshots/:deviceId/request', authParent, wrap((req, res) => {
  run('INSERT INTO screenshot_requests (device_id) VALUES (?)', [req.params.deviceId]);
  res.json({ message: 'Screenshot requested' });
}));

app.get('/api/screenshots/:deviceId', authParent, wrap((req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 20, 50);
  const rows = queryAll(
    'SELECT id, device_id, timestamp, synced_at FROM screenshots WHERE device_id = ? ORDER BY timestamp DESC LIMIT ?',
    [req.params.deviceId, limit]);
  res.json(rows);
}));

app.get('/api/screenshots/:deviceId/image/:id', wrap((req, res) => {
  const tkn = req.headers.authorization?.replace('Bearer ', '') || req.query.token;
  if (!tkn) return res.status(401).json({ error: 'Missing token' });
  try { jwt.verify(tkn, JWT_SECRET); } catch { return res.status(401).json({ error: 'Invalid token' }); }
  const row = queryOne('SELECT image_data FROM screenshots WHERE id = ? AND device_id = ?',
    [req.params.id, req.params.deviceId]);
  if (!row || !row.image_data) return res.status(404).json({ error: 'Screenshot not found' });
  res.set('Content-Type', 'image/jpeg');
  res.set('Cache-Control', 'public, max-age=3600');
  res.send(Buffer.from(row.image_data));
}));

// ═══════════════════════════════════════════
// CAMERA ROUTES
// ═══════════════════════════════════════════

app.post('/api/sync/camera', authDevice, wrap((req, res) => {
  const { image, camera, timestamp } = req.body;
  if (!image) return res.status(400).json({ error: 'image (base64) required' });
  const imageBuffer = Buffer.from(image, 'base64');
  const ts = timestamp || new Date().toISOString();
  const cam = camera || 'back';
  run('INSERT INTO camera_captures (device_id, image_data, camera_type, timestamp) VALUES (?, ?, ?, ?)',
    [req.device.id, imageBuffer, cam, ts]);
  run('UPDATE camera_requests SET fulfilled = 1 WHERE device_id = ? AND fulfilled = 0',
    [req.device.id]);
  // Keep only last 50
  const count = queryOne('SELECT COUNT(*) as c FROM camera_captures WHERE device_id = ?', [req.device.id]).c;
  if (count > 50) {
    run(`DELETE FROM camera_captures WHERE device_id = ? AND id NOT IN (
      SELECT id FROM camera_captures WHERE device_id = ? ORDER BY timestamp DESC LIMIT 50)`,
      [req.device.id, req.device.id]);
  }
  res.json({ message: 'Camera capture uploaded' });
}));

app.get('/api/sync/camera-requests', authDevice, wrap((req, res) => {
  const pending = queryOne(
    'SELECT * FROM camera_requests WHERE device_id = ? AND fulfilled = 0 ORDER BY requested_at DESC LIMIT 1',
    [req.device.id]);
  res.json({ pending: !!pending, camera: pending ? pending.camera_type : 'back' });
}));

app.post('/api/camera/:deviceId/request', authParent, wrap((req, res) => {
  const camera = req.body.camera || 'back';
  run('INSERT INTO camera_requests (device_id, camera_type) VALUES (?, ?)',
    [req.params.deviceId, camera]);
  res.json({ message: 'Camera capture requested' });
}));

app.post('/api/camera/:deviceId/toggle', authParent, wrap((req, res) => {
  const last = queryOne(
    'SELECT camera_type FROM camera_captures WHERE device_id = ? ORDER BY timestamp DESC LIMIT 1',
    [req.params.deviceId]);
  const newCamera = (last && last.camera_type === 'back') ? 'front' : 'back';
  run('INSERT INTO camera_requests (device_id, camera_type) VALUES (?, ?)',
    [req.params.deviceId, newCamera]);
  res.json({ message: `Switched to ${newCamera} camera`, camera: newCamera });
}));

app.get('/api/camera/:deviceId', authParent, wrap((req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 20, 50);
  const rows = queryAll(
    'SELECT id, device_id, camera_type, timestamp, synced_at FROM camera_captures WHERE device_id = ? ORDER BY timestamp DESC LIMIT ?',
    [req.params.deviceId, limit]);
  res.json(rows);
}));

app.get('/api/camera/:deviceId/image/:id', wrap((req, res) => {
  const tkn = req.headers.authorization?.replace('Bearer ', '') || req.query.token;
  if (!tkn) return res.status(401).json({ error: 'Missing token' });
  try { jwt.verify(tkn, JWT_SECRET); } catch { return res.status(401).json({ error: 'Invalid token' }); }
  const row = queryOne('SELECT image_data FROM camera_captures WHERE id = ? AND device_id = ?',
    [req.params.id, req.params.deviceId]);
  if (!row || !row.image_data) return res.status(404).json({ error: 'Camera capture not found' });
  res.set('Content-Type', 'image/jpeg');
  res.set('Cache-Control', 'public, max-age=3600');
  res.send(Buffer.from(row.image_data));
}));

// ═══════════════════════════════════════════
// DASHBOARD DATA ROUTES
// ═══════════════════════════════════════════

app.get('/api/logs/calls/:deviceId', authParent, wrap((req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const offset = (page - 1) * limit;
  const rows = queryAll('SELECT * FROM call_logs WHERE device_id = ? ORDER BY timestamp DESC LIMIT ? OFFSET ?',
    [req.params.deviceId, limit, offset]);
  const total = queryOne('SELECT COUNT(*) as count FROM call_logs WHERE device_id = ?', [req.params.deviceId]).count;
  res.json({ data: rows, total, page, pages: Math.ceil(total / limit) });
}));

app.get('/api/logs/sms/:deviceId', authParent, wrap((req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const offset = (page - 1) * limit;
  const rows = queryAll('SELECT * FROM sms_logs WHERE device_id = ? ORDER BY timestamp DESC LIMIT ? OFFSET ?',
    [req.params.deviceId, limit, offset]);
  const total = queryOne('SELECT COUNT(*) as count FROM sms_logs WHERE device_id = ?', [req.params.deviceId]).count;
  res.json({ data: rows, total, page, pages: Math.ceil(total / limit) });
}));

app.get('/api/logs/notifications/:deviceId', authParent, wrap((req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const offset = (page - 1) * limit;
  const appFilter = req.query.app;
  let query = 'SELECT * FROM app_notifications WHERE device_id = ?';
  let countQuery = 'SELECT COUNT(*) as count FROM app_notifications WHERE device_id = ?';
  const params = [req.params.deviceId];
  if (appFilter) {
    query += ' AND app_name = ?';
    countQuery += ' AND app_name = ?';
    params.push(appFilter);
  }
  const countParams = [...params];
  query += ' ORDER BY timestamp DESC LIMIT ? OFFSET ?';
  params.push(limit, offset);
  const rows = queryAll(query, params);
  const total = queryOne(countQuery, countParams).count;
  res.json({ data: rows, total, page, pages: Math.ceil(total / limit) });
}));

app.get('/api/logs/apps/:deviceId', authParent, wrap((req, res) => {
  const apps = queryAll(
    `SELECT app_name, app_package, COUNT(*) as message_count, MAX(timestamp) as last_activity
     FROM app_notifications WHERE device_id = ? GROUP BY app_name ORDER BY message_count DESC`,
    [req.params.deviceId]);
  res.json(apps);
}));

app.get('/api/location/:deviceId', authParent, wrap((req, res) => {
  const loc = queryOne('SELECT * FROM location_logs WHERE device_id = ? ORDER BY timestamp DESC LIMIT 1',
    [req.params.deviceId]);
  res.json(loc || { error: 'No location data yet' });
}));

app.get('/api/location/:deviceId/history', authParent, wrap((req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const rows = queryAll('SELECT * FROM location_logs WHERE device_id = ? ORDER BY timestamp DESC LIMIT ?',
    [req.params.deviceId, limit]);
  res.json(rows);
}));

app.get('/api/screentime/:deviceId', authParent, wrap((req, res) => {
  const date = req.query.date || new Date().toISOString().split('T')[0];
  const rows = queryAll('SELECT * FROM screen_time WHERE device_id = ? AND date = ? ORDER BY usage_minutes DESC',
    [req.params.deviceId, date]);
  const totalMinutes = rows.reduce((sum, r) => sum + (r.usage_minutes || 0), 0);
  res.json({ date, totalMinutes, apps: rows });
}));

app.get('/api/appinstalls/:deviceId', authParent, wrap((req, res) => {
  const rows = queryAll('SELECT * FROM app_installs WHERE device_id = ? ORDER BY installed_at DESC',
    [req.params.deviceId]);
  res.json(rows);
}));

app.get('/api/contacts/:deviceId', authParent, wrap((req, res) => {
  const rows = queryAll(
    'SELECT *, (call_count + sms_count) as total_interactions FROM contact_stats WHERE device_id = ? ORDER BY total_interactions DESC',
    [req.params.deviceId]);
  res.json(rows);
}));

app.get('/api/browsing/:deviceId', authParent, wrap((req, res) => {
  const page = parseInt(req.query.page) || 1;
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const offset = (page - 1) * limit;
  const rows = queryAll('SELECT * FROM browsing_history WHERE device_id = ? ORDER BY timestamp DESC LIMIT ? OFFSET ?',
    [req.params.deviceId, limit, offset]);
  const total = queryOne('SELECT COUNT(*) as count FROM browsing_history WHERE device_id = ?', [req.params.deviceId]).count;
  res.json({ data: rows, total, page, pages: Math.ceil(total / limit) });
}));

app.get('/api/geofences/:deviceId', authParent, wrap((req, res) => {
  const rows = queryAll('SELECT * FROM geofences WHERE device_id = ? ORDER BY created_at DESC',
    [req.params.deviceId]);
  res.json(rows);
}));

app.post('/api/geofences', authParent, wrap((req, res) => {
  const { device_id, name, latitude, longitude, radius_meters } = req.body;
  if (!device_id || !name || latitude == null || longitude == null || radius_meters == null) {
    return res.status(400).json({ error: 'device_id, name, latitude, longitude, and radius_meters required' });
  }
  run('INSERT INTO geofences (device_id, name, latitude, longitude, radius_meters) VALUES (?, ?, ?, ?, ?)',
    [device_id, name, latitude, longitude, radius_meters]);
  res.json({ message: 'Geofence created' });
}));

app.delete('/api/geofences/:id', authParent, wrap((req, res) => {
  run('DELETE FROM geofence_events WHERE geofence_id = ?', [req.params.id]);
  run('DELETE FROM geofences WHERE id = ?', [req.params.id]);
  res.json({ message: 'Geofence deleted' });
}));

app.get('/api/geofence-events/:deviceId', authParent, wrap((req, res) => {
  const rows = queryAll(
    `SELECT ge.*, g.name as geofence_name FROM geofence_events ge
     LEFT JOIN geofences g ON ge.geofence_id = g.id
     WHERE ge.device_id = ? ORDER BY ge.timestamp DESC`,
    [req.params.deviceId]);
  res.json(rows);
}));

app.get('/api/stats/:deviceId', authParent, wrap((req, res) => {
  const did = req.params.deviceId;
  const today = new Date().toISOString().split('T')[0];
  const callsToday = queryOne("SELECT COUNT(*) as c FROM call_logs WHERE device_id = ? AND date(timestamp) = ?", [did, today]).c;
  const smsToday = queryOne("SELECT COUNT(*) as c FROM sms_logs WHERE device_id = ? AND date(timestamp) = ?", [did, today]).c;
  const notifsToday = queryOne("SELECT COUNT(*) as c FROM app_notifications WHERE device_id = ? AND date(timestamp) = ?", [did, today]).c;
  const totalCalls = queryOne("SELECT COUNT(*) as c FROM call_logs WHERE device_id = ?", [did]).c;
  const totalSms = queryOne("SELECT COUNT(*) as c FROM sms_logs WHERE device_id = ?", [did]).c;
  const totalNotifs = queryOne("SELECT COUNT(*) as c FROM app_notifications WHERE device_id = ?", [did]).c;
  const lastLoc = queryOne("SELECT * FROM location_logs WHERE device_id = ? ORDER BY timestamp DESC LIMIT 1", [did]);
  const screenTimeToday = queryOne("SELECT COALESCE(SUM(usage_minutes), 0) as total FROM screen_time WHERE device_id = ? AND date = ?", [did, today]).total;
  res.json({
    today: { calls: callsToday, sms: smsToday, notifications: notifsToday, screenTimeMinutes: screenTimeToday },
    total: { calls: totalCalls, sms: totalSms, notifications: totalNotifs },
    location: lastLoc || null
  });
}));

// Serve dashboard
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'dashboard', 'index.html'));
});

// 404 handler for undefined API routes - return JSON, not HTML
app.use('/api', (req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
});

// Global error handler - always return JSON, never HTML
app.use((err, req, res, next) => {
  console.error('Unhandled error:', err);
  if (!res.headersSent) res.status(500).json({ error: err.message || 'Internal server error' });
});

// Start server
getDb().then(() => {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GuardianView API running on http://localhost:${PORT}`);
  });
}).catch(err => {
  console.error('Failed to initialize database:', err);
  process.exit(1);
});
