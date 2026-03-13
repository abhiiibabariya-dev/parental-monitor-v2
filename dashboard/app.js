const API = window.location.origin + '/api';
let token = localStorage.getItem('pm_token');
let currentDevice = null;
let currentAppFilter = '';
let leafletMap = null;
let leafletMarker = null;
let leafletAccuracyCircle = null;

// ─── API Helper ───
async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...opts.headers };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(API + path, { ...opts, headers });
  } catch (e) {
    throw new Error('Cannot connect to server.');
  }
  let data;
  try { data = await res.json(); } catch (e) {
    throw new Error(`Server returned ${res.status} with non-JSON response`);
  }
  if (!res.ok) {
    if (res.status === 401 && token) {
      token = null;
      localStorage.removeItem('pm_token');
      localStorage.removeItem('pm_user');
      document.getElementById('dashboard-screen').classList.remove('active');
      document.getElementById('login-screen').classList.add('active');
      document.getElementById('login-error').textContent = 'Session expired. Please sign in again.';
    }
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

// ─── Auth ───
document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = document.getElementById('login-user').value.trim();
  const password = document.getElementById('login-pass').value;
  if (!username || !password) { document.getElementById('login-error').textContent = 'Please enter username and password'; return; }
  try {
    const data = await api('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
    token = data.token;
    localStorage.setItem('pm_token', token);
    localStorage.setItem('pm_user', data.username);
    showDashboard();
  } catch (err) { document.getElementById('login-error').textContent = err.message; }
});

document.getElementById('btn-show-register').addEventListener('click', () => {
  document.getElementById('login-view').style.display = 'none';
  document.getElementById('register-view').style.display = 'block';
  document.getElementById('login-error').textContent = '';
  document.getElementById('register-error').textContent = '';
});

document.getElementById('btn-show-login').addEventListener('click', () => {
  document.getElementById('register-view').style.display = 'none';
  document.getElementById('login-view').style.display = 'block';
  document.getElementById('login-error').textContent = '';
  document.getElementById('register-error').textContent = '';
});

document.getElementById('register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const username = document.getElementById('reg-user').value.trim();
  const password = document.getElementById('reg-pass').value;
  if (!username || !password) { document.getElementById('register-error').textContent = 'Please enter username and password'; return; }
  try {
    await api('/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) });
    const data = await api('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) });
    token = data.token;
    localStorage.setItem('pm_token', token);
    localStorage.setItem('pm_user', data.username);
    showDashboard();
  } catch (err) { document.getElementById('register-error').textContent = err.message; }
});

document.getElementById('btn-logout').addEventListener('click', () => {
  token = null;
  localStorage.removeItem('pm_token');
  localStorage.removeItem('pm_user');
  document.getElementById('dashboard-screen').classList.remove('active');
  document.getElementById('login-screen').classList.add('active');
});

// ─── Dashboard ───
function showDashboard() {
  document.getElementById('login-screen').classList.remove('active');
  document.getElementById('dashboard-screen').classList.add('active');
  const user = localStorage.getItem('pm_user') || 'Parent';
  document.getElementById('user-display').textContent = user;
  document.getElementById('user-avatar').textContent = user.charAt(0).toUpperCase();
  loadDevices();
}

async function loadDevices() {
  try {
    const devices = await api('/devices');
    const sel = document.getElementById('device-select');
    sel.innerHTML = '<option value="">Select a device...</option>';
    devices.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = `${d.name} (${d.platform})`;
      sel.appendChild(opt);
    });
  } catch (err) { console.error('Failed to load devices:', err); }
}

document.getElementById('device-select').addEventListener('change', (e) => {
  currentDevice = e.target.value;
  if (currentDevice) { loadStats(); loadCurrentTab(); }
});

// ─── Sidebar Navigation ───
document.querySelectorAll('.nav-item').forEach(item => {
  item.addEventListener('click', () => {
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
    item.classList.add('active');
    document.getElementById(`tab-${item.dataset.tab}`).classList.add('active');
    loadCurrentTab();
  });
});

document.getElementById('btn-mobile-menu').addEventListener('click', () => {
  document.querySelector('.sidebar').classList.toggle('open');
});

document.getElementById('btn-refresh').addEventListener('click', () => {
  if (currentDevice) { loadStats(); loadCurrentTab(); }
});

// ─── Stats ───
async function loadStats() {
  if (!currentDevice) return;
  try {
    const stats = await api(`/stats/${currentDevice}`);
    document.getElementById('stat-calls-today').textContent = stats.today.calls;
    document.getElementById('stat-sms-today').textContent = stats.today.sms;
    document.getElementById('stat-notifs-today').textContent = stats.today.notifications;
    document.getElementById('stat-calls-total').textContent = stats.total.calls;
    document.getElementById('stat-sms-total').textContent = stats.total.sms;
    document.getElementById('stat-notifs-total').textContent = stats.total.notifications;
    const locInfo = document.getElementById('overview-location-info');
    if (stats.location) {
      const mapUrl = `https://www.openstreetmap.org/?mlat=${stats.location.latitude}&mlon=${stats.location.longitude}#map=16/${stats.location.latitude}/${stats.location.longitude}`;
      locInfo.innerHTML = `<div style="display:flex;align-items:center;gap:12px;">
        <span class="material-symbols-rounded" style="font-size:32px;color:var(--accent-green);">location_on</span>
        <div><div style="font-size:15px;font-weight:600;">${stats.location.latitude.toFixed(6)}, ${stats.location.longitude.toFixed(6)}</div>
        <div style="font-size:12px;color:var(--text-muted);">Accuracy: ${Math.round(stats.location.accuracy)}m | ${formatTime(stats.location.timestamp)}</div></div>
        <a href="${mapUrl}" target="_blank" class="btn accent small" style="margin-left:auto;"><span class="material-symbols-rounded">open_in_new</span><span>View Map</span></a></div>`;
    } else {
      locInfo.innerHTML = '<p style="color:var(--text-muted);">No location data yet</p>';
    }
  } catch (err) { console.error('Failed to load stats:', err); }
}

function loadCurrentTab() {
  const activeTab = document.querySelector('.nav-item.active').dataset.tab;
  if (activeTab === 'overview') loadOverview();
  else if (activeTab === 'calls') loadCalls();
  else if (activeTab === 'sms') loadSms();
  else if (activeTab === 'apps') { loadAppChips(); loadApps(); }
  else if (activeTab === 'screentime') loadScreenTime();
  else if (activeTab === 'contacts') loadContacts();
  else if (activeTab === 'browsing') loadBrowsing();
  else if (activeTab === 'geofence') { loadGeofences(); loadGeofenceEvents(); }
  else if (activeTab === 'location') loadLocation();
  else if (activeTab === 'screenshots') loadScreenshots();
  else if (activeTab === 'camera') loadCamera();
}

// ─── Helpers ───
function formatTime(ts) {
  const d = new Date(ts);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `Today, ${time}`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + `, ${time}`;
}

function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function formatDuration(seconds) {
  if (!seconds) return '0s';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function renderPagination(container, page, pages, loadFn) {
  const el = document.getElementById(container);
  el.innerHTML = '';
  if (pages <= 1) return;
  for (let i = 1; i <= Math.min(pages, 10); i++) {
    const btn = document.createElement('button');
    btn.textContent = i;
    if (i === page) btn.classList.add('active');
    btn.addEventListener('click', () => loadFn(i));
    el.appendChild(btn);
  }
}

function showEmpty(id, show) {
  const el = document.getElementById(id);
  if (el) el.style.display = show ? 'block' : 'none';
}

// ─── Overview ───
async function loadOverview() {
  if (!currentDevice) { showEmpty('overview-empty', true); return; }
  try {
    const [calls, sms, notifs] = await Promise.all([
      api(`/logs/calls/${currentDevice}?limit=5`),
      api(`/logs/sms/${currentDevice}?limit=5`),
      api(`/logs/notifications/${currentDevice}?limit=5`)
    ]);
    const items = [];
    calls.data.forEach(c => items.push({ time: c.timestamp, type: `<span class="badge ${c.call_type}">${c.call_type}</span>`, details: `${escapeHtml(c.contact_name || c.phone_number)} - ${formatDuration(c.duration)}` }));
    sms.data.forEach(m => items.push({ time: m.timestamp, type: `<span class="badge ${m.message_type}">SMS ${m.message_type}</span>`, details: `${escapeHtml(m.contact_name || m.phone_number)}: ${escapeHtml(m.body)}` }));
    notifs.data.forEach(n => items.push({ time: n.timestamp, type: `<span class="badge-app">${escapeHtml(n.app_name)}</span>`, details: `${escapeHtml(n.sender)}: ${escapeHtml(n.content)}` }));
    items.sort((a, b) => new Date(b.time) - new Date(a.time));
    const tbody = document.getElementById('recent-activity');
    if (items.length === 0) { tbody.innerHTML = ''; showEmpty('overview-empty', true); }
    else {
      showEmpty('overview-empty', false);
      tbody.innerHTML = items.slice(0, 15).map(i => `<tr><td>${formatTime(i.time)}</td><td>${i.type}</td><td>${i.details}</td></tr>`).join('');
    }
  } catch (err) { console.error(err); }
}

// ─── Call Logs ───
async function loadCalls(page = 1) {
  if (!currentDevice) return;
  try {
    const res = await api(`/logs/calls/${currentDevice}?page=${page}`);
    showEmpty('calls-empty', res.data.length === 0);
    document.getElementById('calls-table').innerHTML = res.data.map(c => `<tr><td>${formatTime(c.timestamp)}</td><td>${escapeHtml(c.phone_number)}</td><td>${escapeHtml(c.contact_name) || '<span style="color:var(--text-muted)">Unknown</span>'}</td><td><span class="badge ${c.call_type}">${c.call_type}</span></td><td>${formatDuration(c.duration)}</td></tr>`).join('');
    renderPagination('calls-pagination', res.page, res.pages, loadCalls);
  } catch (err) { console.error(err); }
}

// ─── SMS ───
async function loadSms(page = 1) {
  if (!currentDevice) return;
  try {
    const res = await api(`/logs/sms/${currentDevice}?page=${page}`);
    showEmpty('sms-empty', res.data.length === 0);
    document.getElementById('sms-table').innerHTML = res.data.map(m => `<tr><td>${formatTime(m.timestamp)}</td><td>${escapeHtml(m.phone_number)}</td><td>${escapeHtml(m.contact_name) || '<span style="color:var(--text-muted)">Unknown</span>'}</td><td><span class="badge ${m.message_type}">${m.message_type}</span></td><td title="${escapeHtml(m.body)}">${escapeHtml(m.body)}</td></tr>`).join('');
    renderPagination('sms-pagination', res.page, res.pages, loadSms);
  } catch (err) { console.error(err); }
}

// ─── App Messages ───
async function loadAppChips() {
  if (!currentDevice) return;
  try {
    const apps = await api(`/logs/apps/${currentDevice}`);
    const container = document.getElementById('app-chips');
    let html = `<span class="app-chip ${currentAppFilter === '' ? 'active' : ''}" data-app="">All Apps</span>`;
    apps.forEach(a => { html += `<span class="app-chip ${currentAppFilter === a.app_name ? 'active' : ''}" data-app="${escapeHtml(a.app_name)}">${escapeHtml(a.app_name)} <span class="count">${a.message_count}</span></span>`; });
    container.innerHTML = html;
    container.querySelectorAll('.app-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        currentAppFilter = chip.dataset.app;
        container.querySelectorAll('.app-chip').forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        loadApps();
      });
    });
  } catch (err) { console.error(err); }
}

async function loadApps(page = 1) {
  if (!currentDevice) return;
  const query = currentAppFilter ? `&app=${encodeURIComponent(currentAppFilter)}` : '';
  try {
    const res = await api(`/logs/notifications/${currentDevice}?page=${page}${query}`);
    showEmpty('apps-empty', res.data.length === 0);
    document.getElementById('apps-table').innerHTML = res.data.map(n => `<tr><td>${formatTime(n.timestamp)}</td><td><span class="badge-app">${escapeHtml(n.app_name)}</span></td><td>${escapeHtml(n.sender) || '<span style="color:var(--text-muted)">-</span>'}</td><td>${escapeHtml(n.title) || '<span style="color:var(--text-muted)">-</span>'}</td><td title="${escapeHtml(n.content)}">${escapeHtml(n.content)}</td></tr>`).join('');
    renderPagination('apps-pagination', res.page, res.pages, loadApps);
  } catch (err) { console.error(err); }
}

// ─── Screen Time ───
async function loadScreenTime() {
  if (!currentDevice) { showEmpty('screentime-empty', true); return; }
  try {
    const data = await api(`/screentime/${currentDevice}`);
    const container = document.getElementById('screentime-list');
    const apps = Array.isArray(data) ? data : (data.apps || []);
    if (apps.length === 0) { container.innerHTML = ''; showEmpty('screentime-empty', true); return; }
    showEmpty('screentime-empty', false);
    const getUsage = (item) => item.usage_seconds != null ? item.usage_seconds : (item.usage_minutes != null ? item.usage_minutes * 60 : 0);
    const maxUsage = Math.max(...apps.map(d => getUsage(d)), 1);
    container.innerHTML = apps.map(item => {
      const totalSeconds = getUsage(item);
      const hours = Math.floor(totalSeconds / 3600);
      const mins = Math.floor((totalSeconds % 3600) / 60);
      const percentage = maxUsage > 0 ? (totalSeconds / maxUsage) * 100 : 0;
      const appName = escapeHtml(item.app_name || item.package_name || 'Unknown');
      return `<div class="usage-row"><span class="usage-app">${appName}</span><div class="usage-bar-container"><div class="usage-bar" style="width:${percentage}%"></div></div><span class="usage-time">${hours}h ${mins}m</span></div>`;
    }).join('');
  } catch (err) { console.error(err); }
}

// ─── Contact Monitoring ───
async function loadContacts() {
  if (!currentDevice) { showEmpty('contacts-empty', true); return; }
  try {
    const data = await api(`/contacts/${currentDevice}`);
    const tbody = document.getElementById('contacts-table');
    if (!data || data.length === 0) { tbody.innerHTML = ''; showEmpty('contacts-empty', true); return; }
    showEmpty('contacts-empty', false);
    data.sort((a, b) => ((b.call_count || 0) + (b.sms_count || 0)) - ((a.call_count || 0) + (a.sms_count || 0)));
    tbody.innerHTML = data.map(c => `<tr><td>${escapeHtml(c.contact_name) || '<span style="color:var(--text-muted)">Unknown</span>'}</td><td>${escapeHtml(c.phone_number)}</td><td>${c.call_count || 0}</td><td>${c.sms_count || 0}</td><td>${c.last_contact ? formatTime(c.last_contact) : '<span style="color:var(--text-muted)">-</span>'}</td></tr>`).join('');
  } catch (err) { console.error(err); }
}

// ─── Browsing History ───
async function loadBrowsing(page = 1) {
  if (!currentDevice) { showEmpty('browsing-empty', true); return; }
  try {
    const res = await api(`/browsing/${currentDevice}?page=${page}`);
    const tbody = document.getElementById('browsing-table');
    const data = res.data || res;
    if (!data || data.length === 0) { tbody.innerHTML = ''; showEmpty('browsing-empty', true); return; }
    showEmpty('browsing-empty', false);
    tbody.innerHTML = data.map(b => {
      const url = escapeHtml(b.url || '');
      const truncUrl = url.length > 50 ? url.substring(0, 50) + '...' : url;
      return `<tr><td>${b.timestamp ? formatTime(b.timestamp) : '-'}</td><td><a href="${url}" target="_blank" style="color:var(--accent-blue);text-decoration:none;" title="${url}">${truncUrl}</a></td><td>${escapeHtml(b.title) || '<span style="color:var(--text-muted)">-</span>'}</td><td>${escapeHtml(b.browser) || '<span style="color:var(--text-muted)">-</span>'}</td></tr>`;
    }).join('');
    if (res.pages) renderPagination('browsing-pagination', res.page, res.pages, loadBrowsing);
  } catch (err) { console.error(err); }
}

// ─── Geofences ───
async function loadGeofences() {
  if (!currentDevice) { showEmpty('geofence-empty', true); return; }
  try {
    const data = await api(`/geofences/${currentDevice}`);
    const tbody = document.getElementById('geofence-table');
    if (!data || data.length === 0) { tbody.innerHTML = ''; showEmpty('geofence-empty', true); return; }
    showEmpty('geofence-empty', false);
    tbody.innerHTML = data.map(g => `<tr><td>${escapeHtml(g.name)}</td><td>${Number(g.latitude).toFixed(6)}</td><td>${Number(g.longitude).toFixed(6)}</td><td>${g.radius_meters || g.radius || 0}m</td><td><button class="btn accent small btn-delete-geofence" data-id="${g.id}"><span class="material-symbols-rounded">delete</span><span>Delete</span></button></td></tr>`).join('');
    tbody.querySelectorAll('.btn-delete-geofence').forEach(btn => {
      btn.addEventListener('click', async () => {
        if (!confirm('Delete this geofence?')) return;
        try { await api(`/geofences/${btn.dataset.id}`, { method: 'DELETE' }); loadGeofences(); loadGeofenceEvents(); }
        catch (err) { alert(err.message); }
      });
    });
  } catch (err) { console.error(err); }
}

document.getElementById('btn-add-geofence').addEventListener('click', async () => {
  const name = document.getElementById('geo-name').value.trim();
  const latitude = parseFloat(document.getElementById('geo-lat').value);
  const longitude = parseFloat(document.getElementById('geo-lon').value);
  const radius_meters = parseInt(document.getElementById('geo-radius').value) || 200;
  if (!name || isNaN(latitude) || isNaN(longitude)) { alert('Please fill in zone name, latitude, and longitude.'); return; }
  try {
    await api('/geofences', { method: 'POST', body: JSON.stringify({ device_id: currentDevice, name, latitude, longitude, radius_meters }) });
    document.getElementById('geo-name').value = '';
    document.getElementById('geo-lat').value = '';
    document.getElementById('geo-lon').value = '';
    document.getElementById('geo-radius').value = '200';
    loadGeofences();
  } catch (err) { alert(err.message); }
});

async function loadGeofenceEvents() {
  if (!currentDevice) { showEmpty('geofence-events-empty', true); return; }
  try {
    const data = await api(`/geofence-events/${currentDevice}`);
    const tbody = document.getElementById('geofence-events-table');
    if (!data || data.length === 0) { tbody.innerHTML = ''; showEmpty('geofence-events-empty', true); return; }
    showEmpty('geofence-events-empty', false);
    tbody.innerHTML = data.map(e => {
      const eventType = (e.event_type || e.event || '').toLowerCase();
      const isEnter = eventType.includes('enter');
      return `<tr><td>${e.timestamp ? formatTime(e.timestamp) : '-'}</td><td>${escapeHtml(e.geofence_name || e.zone_name || e.name || '')}</td><td><span class="badge ${isEnter ? 'badge-enter' : 'badge-exit'}">${isEnter ? 'Entered' : 'Exited'}</span></td></tr>`;
    }).join('');
  } catch (err) { console.error(err); }
}

// ─── Location ───
function initLeafletMap() {
  const mapDiv = document.getElementById('location-map');
  if (leafletMap) return;
  leafletMap = L.map(mapDiv).setView([20, 0], 2);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap contributors', maxZoom: 19 }).addTo(leafletMap);
}

async function loadLocation() {
  const mapDiv = document.getElementById('location-map');
  if (!currentDevice) {
    showEmpty('location-empty', true);
    if (leafletMap) { leafletMap.remove(); leafletMap = null; leafletMarker = null; }
    mapDiv.innerHTML = '<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--text-muted);">Select a device to view location</div>';
    return;
  }
  try {
    const [current, history] = await Promise.all([api(`/location/${currentDevice}`), api(`/location/${currentDevice}/history?limit=50`)]);
    if (!leafletMap) { mapDiv.innerHTML = ''; initLeafletMap(); }
    if (current && current.latitude) {
      leafletMap.setView([current.latitude, current.longitude], 16);
      if (leafletMarker) leafletMarker.setLatLng([current.latitude, current.longitude]);
      else leafletMarker = L.marker([current.latitude, current.longitude]).addTo(leafletMap);
      leafletMarker.bindPopup(`<b>Current Location</b><br>Lat: ${current.latitude.toFixed(6)}<br>Lon: ${current.longitude.toFixed(6)}<br>Accuracy: ${Math.round(current.accuracy)}m<br>${formatTime(current.timestamp)}`);
      if (leafletAccuracyCircle) leafletMap.removeLayer(leafletAccuracyCircle);
      leafletAccuracyCircle = L.circle([current.latitude, current.longitude], { radius: current.accuracy || 50, color: '#58a6ff', fillColor: '#58a6ff', fillOpacity: 0.1, weight: 1 }).addTo(leafletMap);
    } else {
      leafletMap.setView([20, 0], 2);
      if (leafletMarker) { leafletMap.removeLayer(leafletMarker); leafletMarker = null; }
    }
    setTimeout(() => { if (leafletMap) leafletMap.invalidateSize(); }, 100);
    const tbody = document.getElementById('location-table');
    showEmpty('location-empty', history.length === 0);
    tbody.innerHTML = history.map(l => {
      const mapUrl = `https://www.openstreetmap.org/?mlat=${l.latitude}&mlon=${l.longitude}#map=16/${l.latitude}/${l.longitude}`;
      return `<tr><td>${formatTime(l.timestamp)}</td><td>${l.latitude.toFixed(6)}</td><td>${l.longitude.toFixed(6)}</td><td>${Math.round(l.accuracy)}m</td><td><a href="${mapUrl}" target="_blank" style="color:var(--accent-blue);text-decoration:none;">View</a></td></tr>`;
    }).join('');
  } catch (err) { console.error(err); }
}

// ─── Screenshots ───
async function loadScreenshots() {
  if (!currentDevice) { showEmpty('screenshot-empty', true); showEmpty('screenshot-history-empty', true); document.getElementById('screenshot-gallery').innerHTML = ''; return; }
  try {
    const data = await api(`/screenshots/${currentDevice}?limit=20`);
    const screenshots = Array.isArray(data) ? data : (data.data || []);
    const latestDiv = document.getElementById('latest-screenshot');
    const imgToken = encodeURIComponent(token);
    if (screenshots.length > 0) {
      showEmpty('screenshot-empty', false);
      const latest = screenshots[0];
      const latestUrl = `${API}/screenshots/${currentDevice}/image/${latest.id}?token=${imgToken}`;
      latestDiv.innerHTML = `<img src="${latestUrl}" alt="Latest screenshot" style="cursor:pointer;" onclick="viewScreenshot('${latestUrl}')"><p style="color:var(--text-secondary);font-size:13px;margin-top:10px;"><span class="material-symbols-rounded" style="font-size:16px;vertical-align:middle;">schedule</span> Captured: ${formatTime(latest.timestamp)}</p>`;
    } else {
      showEmpty('screenshot-empty', true);
      latestDiv.innerHTML = '<div class="empty-state" id="screenshot-empty"><span class="material-symbols-rounded">screenshot_monitor</span><p>No screenshots captured yet</p></div>';
    }
    const gallery = document.getElementById('screenshot-gallery');
    if (screenshots.length > 1) {
      showEmpty('screenshot-history-empty', false);
      gallery.innerHTML = screenshots.slice(1).map(s => {
        const sUrl = `${API}/screenshots/${currentDevice}/image/${s.id}?token=${imgToken}`;
        return `<div class="screenshot-item" onclick="viewScreenshot('${sUrl}')"><img src="${sUrl}" alt="Screenshot" loading="lazy"><div class="screenshot-meta"><span class="material-symbols-rounded" style="font-size:14px;">schedule</span>${formatTime(s.timestamp)}</div></div>`;
      }).join('');
    } else { gallery.innerHTML = ''; showEmpty('screenshot-history-empty', screenshots.length === 0); }
  } catch (err) { console.error('Failed to load screenshots:', err); }
}

function viewScreenshot(url) {
  let viewer = document.querySelector('.screenshot-viewer');
  if (!viewer) { viewer = document.createElement('div'); viewer.className = 'screenshot-viewer'; viewer.addEventListener('click', () => viewer.classList.remove('active')); document.body.appendChild(viewer); }
  viewer.innerHTML = `<img src="${url}" alt="Screenshot fullscreen">`;
  viewer.classList.add('active');
}

document.getElementById('btn-request-screenshot').addEventListener('click', async () => {
  if (!currentDevice) { alert('Please select a device first.'); return; }
  try { await api(`/screenshots/${currentDevice}/request`, { method: 'POST' }); alert('Screenshot request sent! The device will capture the screen on next sync.'); }
  catch (err) { alert('Failed to request screenshot: ' + err.message); }
});

// ─── Camera ───
async function loadCamera() {
  if (!currentDevice) {
    showEmpty('camera-empty', true); showEmpty('camera-history-empty', true);
    document.getElementById('camera-feed').style.display = 'none';
    document.getElementById('camera-timestamp').style.display = 'none';
    document.getElementById('camera-gallery').innerHTML = '';
    return;
  }
  try {
    const data = await api(`/camera/${currentDevice}?limit=20`);
    const captures = Array.isArray(data) ? data : (data.data || []);
    const camToken = encodeURIComponent(token);
    const feedImg = document.getElementById('camera-feed');
    const tsEl = document.getElementById('camera-timestamp');
    if (captures.length > 0) {
      showEmpty('camera-empty', false);
      const latest = captures[0];
      const latestUrl = `${API}/camera/${currentDevice}/image/${latest.id}?token=${camToken}`;
      feedImg.src = latestUrl;
      feedImg.style.display = 'block';
      document.getElementById('camera-time-text').textContent = `Captured: ${formatTime(latest.timestamp)} (${latest.camera_type || 'back'} camera)`;
      tsEl.style.display = 'block';
    } else {
      showEmpty('camera-empty', true);
      feedImg.style.display = 'none';
      tsEl.style.display = 'none';
    }
    const gallery = document.getElementById('camera-gallery');
    if (captures.length > 1) {
      showEmpty('camera-history-empty', false);
      gallery.innerHTML = captures.slice(1).map(c => {
        const cUrl = `${API}/camera/${currentDevice}/image/${c.id}?token=${camToken}`;
        return `<div class="screenshot-item" onclick="viewScreenshot('${cUrl}')"><img src="${cUrl}" alt="Camera capture" loading="lazy"><div class="screenshot-meta"><span class="material-symbols-rounded" style="font-size:14px;">schedule</span>${formatTime(c.timestamp)} (${c.camera_type || 'back'})</div></div>`;
      }).join('');
    } else { gallery.innerHTML = ''; showEmpty('camera-history-empty', captures.length === 0); }
  } catch (err) { console.error('Failed to load camera captures:', err); }
}

document.getElementById('btn-request-camera').addEventListener('click', async () => {
  if (!currentDevice) { alert('Please select a device first.'); return; }
  try {
    await api(`/camera/${currentDevice}/request`, { method: 'POST', body: JSON.stringify({ camera: 'back' }) });
    alert('Camera capture requested! The device will capture on next sync.');
  } catch (err) { alert('Failed to request camera capture: ' + err.message); }
});

document.getElementById('btn-toggle-camera').addEventListener('click', async () => {
  if (!currentDevice) { alert('Please select a device first.'); return; }
  try {
    const result = await api(`/camera/${currentDevice}/toggle`, { method: 'POST' });
    alert(`Switched to ${result.camera} camera. Capture will happen on next sync.`);
  } catch (err) { alert('Failed to toggle camera: ' + err.message); }
});

// ─── Add Device Modal ───
document.getElementById('btn-add-device').addEventListener('click', () => {
  document.getElementById('device-modal').classList.add('active');
  document.getElementById('device-result').classList.remove('show');
  document.getElementById('device-name').value = '';
});

document.getElementById('btn-cancel-device').addEventListener('click', () => {
  document.getElementById('device-modal').classList.remove('active');
});

document.getElementById('device-modal').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) document.getElementById('device-modal').classList.remove('active');
});

document.getElementById('btn-save-device').addEventListener('click', async () => {
  const name = document.getElementById('device-name').value;
  const platform = document.getElementById('device-platform').value;
  if (!name) return;
  try {
    const device = await api('/devices/register', { method: 'POST', body: JSON.stringify({ name, platform }) });
    const result = document.getElementById('device-result');
    result.innerHTML = `<strong>Device registered successfully!</strong><br><br><strong>Device ID:</strong><br><span class="key-value">${device.id}</span><br><br><strong>API Key:</strong><br><span class="key-value">${device.apiKey}</span><br><br>Copy this API key into the child's phone app.<br>This key will not be shown again.`;
    result.classList.add('show');
    loadDevices();
  } catch (err) { alert(err.message); }
});

// ─── Live auto-refresh every 1 second ───
let liveRefreshing = false;
setInterval(async () => {
  if (!currentDevice || liveRefreshing) return;
  liveRefreshing = true;
  try { await Promise.all([loadStats(), loadCurrentTab()]); }
  catch (e) { console.error('Live refresh error:', e); }
  finally { liveRefreshing = false; }
}, 1000);

// ─── Init ───
if (token) showDashboard();
