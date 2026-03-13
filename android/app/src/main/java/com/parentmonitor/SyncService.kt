package com.parentmonitor

import android.app.*
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.database.Cursor
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Process
import android.provider.CallLog
import android.provider.ContactsContract
import android.provider.Telephony
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.*
import java.util.concurrent.Executors

class SyncService : Service(), LocationListener {

    private val executor = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var prefs: android.content.SharedPreferences
    private var lastCallSync = 0L
    private var lastSmsSync = 0L
    private var lastLocation: Location? = null
    private var lastSentLat = 0.0
    private var lastSentLng = 0.0
    private var locationManager: LocationManager? = null
    private var syncCount = 0L

    companion object {
        private const val SYNC_INTERVAL_MS = 1000L       // 1 second
        private const val HEAVY_SYNC_EVERY = 30           // heavy data every 30 syncs (30 seconds)
        private const val LOCATION_INTERVAL_MS = 1000L    // 1 second GPS updates
        private const val LOCATION_DISTANCE_M = 0f        // no distance filter
        private const val LOCATION_CHANGE_THRESHOLD = 0.00005 // ~5 meters in degrees
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        prefs = getSharedPreferences("parent_monitor", MODE_PRIVATE)
        lastCallSync = prefs.getLong("last_call_sync", System.currentTimeMillis() - 86400000)
        lastSmsSync = prefs.getLong("last_sms_sync", System.currentTimeMillis() - 86400000)
        try {
            startForegroundNotification()
            startLocationUpdates()
        } catch (e: Exception) {
            e.printStackTrace()
            stopSelf()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        scheduleSync()
        return START_STICKY
    }

    override fun onDestroy() {
        super.onDestroy()
        handler.removeCallbacksAndMessages(null)
        try { locationManager?.removeUpdates(this) } catch (e: Exception) { e.printStackTrace() }
    }

    override fun onLocationChanged(location: Location) {
        lastLocation = location
    }

    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) {}
    override fun onProviderDisabled(provider: String) {}

    private fun startLocationUpdates() {
        if (ContextCompat.checkSelfPermission(this, android.Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED) return
        try {
            locationManager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
            locationManager?.requestLocationUpdates(LocationManager.GPS_PROVIDER, LOCATION_INTERVAL_MS, LOCATION_DISTANCE_M, this, Looper.getMainLooper())
            locationManager?.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, LOCATION_INTERVAL_MS, LOCATION_DISTANCE_M, this, Looper.getMainLooper())
            lastLocation = locationManager?.getLastKnownLocation(LocationManager.GPS_PROVIDER)
                ?: locationManager?.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
        } catch (e: Exception) { e.printStackTrace() }
    }

    private fun startForegroundNotification() {
        val channelId = "parent_monitor_sync"
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(channelId, "Family Safety", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Background sync service"; setShowBadge(false)
            }
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(channel)
        }
        val notification = NotificationCompat.Builder(this, channelId)
            .setContentTitle("Family Safety").setContentText("Keeping your family safe")
            .setSmallIcon(android.R.drawable.ic_dialog_info).setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW).build()

        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
        } else { startForeground(1, notification) }
    }

    private fun scheduleSync() {
        executor.execute { performBatchSync() }
        handler.postDelayed(object : Runnable {
            override fun run() {
                if (prefs.getBoolean("monitoring_active", false)) {
                    executor.execute { performBatchSync() }
                    handler.postDelayed(this, SYNC_INTERVAL_MS)
                }
            }
        }, SYNC_INTERVAL_MS)
    }

    private fun performBatchSync() {
        val batch = JSONObject()
        var hasData = false
        val dateFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US)

        // --- Lightweight data (every 1 second) ---

        // Calls (delta only)
        try {
            val calls = getNewCalls(dateFormat)
            if (calls.length() > 0) { batch.put("calls", calls); hasData = true }
        } catch (e: Exception) { e.printStackTrace() }

        // SMS (delta only)
        try {
            val messages = getNewSms(dateFormat)
            if (messages.length() > 0) { batch.put("messages", messages); hasData = true }
        } catch (e: Exception) { e.printStackTrace() }

        // Notifications (delta - from pending file)
        try {
            val notifs = getPendingNotifications()
            if (notifs != null && notifs.length() > 0) { batch.put("notifications", notifs); hasData = true }
        } catch (e: Exception) { e.printStackTrace() }

        // Location (only if moved)
        try {
            val loc = lastLocation
            if (loc != null && hasLocationChanged(loc)) {
                batch.put("location", JSONObject().apply {
                    put("latitude", loc.latitude); put("longitude", loc.longitude)
                    put("accuracy", loc.accuracy); put("timestamp", dateFormat.format(Date(loc.time)))
                })
                hasData = true
            }
        } catch (e: Exception) { e.printStackTrace() }

        // --- Heavy data (every 30 seconds) ---
        val isHeavySync = syncCount % HEAVY_SYNC_EVERY == 0L

        if (isHeavySync) {
            try {
                val screentime = getScreenTime()
                if (screentime.length() > 0) { batch.put("screentime", screentime); hasData = true }
            } catch (e: Exception) { e.printStackTrace() }

            try {
                val contacts = getContactStats(dateFormat)
                if (contacts.length() > 0) { batch.put("contacts", contacts); hasData = true }
            } catch (e: Exception) { e.printStackTrace() }

            try {
                val browsing = getBrowsingHistory(dateFormat)
                if (browsing.length() > 0) { batch.put("browsing", browsing); hasData = true }
            } catch (e: Exception) { e.printStackTrace() }
        }

        syncCount++

        // Skip if nothing to send - saves bandwidth
        if (!hasData) return

        // Send single batched request
        val response = sendToServer("/api/sync/batch", batch)
        if (response != null) {
            // Update sync timestamps on success
            if (batch.has("calls")) prefs.edit().putLong("last_call_sync", lastCallSync).apply()
            if (batch.has("messages")) prefs.edit().putLong("last_sms_sync", lastSmsSync).apply()
            if (batch.has("notifications")) File(filesDir, "pending_notifications.json").writeText("[]")
            if (batch.has("location")) {
                val loc = lastLocation
                if (loc != null) { lastSentLat = loc.latitude; lastSentLng = loc.longitude }
            }

            // Handle screenshot/camera requests from batch response
            try {
                if (response.optBoolean("screenshot_pending", false)) {
                    handleScreenshotRequest()
                }
                if (response.optBoolean("camera_pending", false)) {
                    val cameraType = response.optString("camera_type", "back")
                    handleCameraRequest(cameraType)
                }
            } catch (e: Exception) { e.printStackTrace() }
        }
    }

    private fun hasLocationChanged(loc: Location): Boolean {
        return Math.abs(loc.latitude - lastSentLat) > LOCATION_CHANGE_THRESHOLD ||
               Math.abs(loc.longitude - lastSentLng) > LOCATION_CHANGE_THRESHOLD
    }

    private fun getNewCalls(dateFormat: SimpleDateFormat): JSONArray {
        val calls = JSONArray()
        if (ContextCompat.checkSelfPermission(this, android.Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) return calls
        val cursor: Cursor? = contentResolver.query(
            CallLog.Calls.CONTENT_URI,
            arrayOf(CallLog.Calls.NUMBER, CallLog.Calls.CACHED_NAME, CallLog.Calls.TYPE, CallLog.Calls.DURATION, CallLog.Calls.DATE),
            "${CallLog.Calls.DATE} > ?", arrayOf(lastCallSync.toString()), "${CallLog.Calls.DATE} ASC"
        )
        cursor?.use {
            while (it.moveToNext()) {
                val number = it.getString(0) ?: ""
                val name = it.getString(1) ?: getContactName(number)
                val type = when (it.getInt(2)) {
                    CallLog.Calls.INCOMING_TYPE -> "incoming"
                    CallLog.Calls.OUTGOING_TYPE -> "outgoing"
                    else -> "missed"
                }
                val duration = it.getLong(3)
                val date = it.getLong(4)
                calls.put(JSONObject().apply {
                    put("phone_number", number); put("contact_name", name); put("call_type", type)
                    put("duration", duration); put("timestamp", dateFormat.format(Date(date)))
                })
                lastCallSync = maxOf(lastCallSync, date)
            }
        }
        return calls
    }

    private fun getNewSms(dateFormat: SimpleDateFormat): JSONArray {
        val messages = JSONArray()
        if (ContextCompat.checkSelfPermission(this, android.Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) return messages
        fetchSmsInto(Telephony.Sms.Inbox.CONTENT_URI, "incoming", messages, dateFormat)
        fetchSmsInto(Telephony.Sms.Sent.CONTENT_URI, "outgoing", messages, dateFormat)
        return messages
    }

    private fun fetchSmsInto(uri: Uri, type: String, messages: JSONArray, dateFormat: SimpleDateFormat) {
        val cursor = contentResolver.query(uri,
            arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE),
            "${Telephony.Sms.DATE} > ?", arrayOf(lastSmsSync.toString()), "${Telephony.Sms.DATE} ASC")
        cursor?.use {
            while (it.moveToNext()) {
                val number = it.getString(0) ?: ""; val body = it.getString(1) ?: ""; val date = it.getLong(2)
                messages.put(JSONObject().apply {
                    put("phone_number", number); put("contact_name", getContactName(number))
                    put("message_type", type); put("body", body); put("timestamp", dateFormat.format(Date(date)))
                })
                lastSmsSync = maxOf(lastSmsSync, date)
            }
        }
    }

    private fun getPendingNotifications(): JSONArray? {
        val file = File(filesDir, "pending_notifications.json")
        if (!file.exists()) return null
        val content = file.readText()
        if (content.isEmpty() || content == "[]") return null
        val arr = JSONArray(content)
        return if (arr.length() > 0) arr else null
    }

    private fun getScreenTime(): JSONArray {
        val apps = JSONArray()
        val appOps = getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            appOps.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), packageName)
        } else {
            @Suppress("DEPRECATION")
            appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), packageName)
        }
        if (mode != AppOpsManager.MODE_ALLOWED) return apps

        val usageStatsManager = getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
        val cal = Calendar.getInstance().apply { set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0) }
        val stats = usageStatsManager.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, cal.timeInMillis, System.currentTimeMillis())
        if (stats.isNullOrEmpty()) return apps

        val todayStr = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        for (stat in stats) {
            if (stat.totalTimeInForeground <= 0) continue
            val appName = try {
                val appInfo = packageManager.getApplicationInfo(stat.packageName, 0)
                packageManager.getApplicationLabel(appInfo).toString()
            } catch (e: Exception) { stat.packageName }
            apps.put(JSONObject().apply {
                put("app_name", appName); put("app_package", stat.packageName)
                put("usage_minutes", stat.totalTimeInForeground / 60000); put("date", todayStr)
            })
        }
        return apps
    }

    private fun getContactStats(dateFormat: SimpleDateFormat): JSONArray {
        val contacts = JSONArray()
        if (ContextCompat.checkSelfPermission(this, android.Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED &&
            ContextCompat.checkSelfPermission(this, android.Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) return contacts

        val contactMap = mutableMapOf<String, Triple<Int, Int, Long>>()

        if (ContextCompat.checkSelfPermission(this, android.Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED) {
            try {
                contentResolver.query(CallLog.Calls.CONTENT_URI, arrayOf(CallLog.Calls.NUMBER, CallLog.Calls.DATE), null, null, null)?.use {
                    while (it.moveToNext()) {
                        val number = it.getString(0) ?: continue; val date = it.getLong(1)
                        val existing = contactMap[number]
                        contactMap[number] = Triple((existing?.first ?: 0) + 1, existing?.second ?: 0, maxOf(existing?.third ?: 0L, date))
                    }
                }
            } catch (e: SecurityException) { e.printStackTrace() }
        }

        if (ContextCompat.checkSelfPermission(this, android.Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED) {
            try {
                for (uri in listOf(Telephony.Sms.Inbox.CONTENT_URI, Telephony.Sms.Sent.CONTENT_URI)) {
                    contentResolver.query(uri, arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.DATE), null, null, null)?.use {
                        while (it.moveToNext()) {
                            val number = it.getString(0) ?: continue; val date = it.getLong(1)
                            val existing = contactMap[number]
                            contactMap[number] = Triple(existing?.first ?: 0, (existing?.second ?: 0) + 1, maxOf(existing?.third ?: 0L, date))
                        }
                    }
                }
            } catch (e: SecurityException) { e.printStackTrace() }
        }

        if (contactMap.isEmpty()) return contacts
        for ((number, stats) in contactMap) {
            val name = getContactName(number)
            contacts.put(JSONObject().apply {
                put("contact_name", name.ifEmpty { number }); put("phone_number", number)
                put("call_count", stats.first); put("sms_count", stats.second)
                put("last_contact", dateFormat.format(Date(stats.third)))
            })
        }
        return contacts
    }

    private fun getBrowsingHistory(dateFormat: SimpleDateFormat): JSONArray {
        val history = JSONArray()
        try {
            contentResolver.query(Uri.parse("content://com.android.chrome.browser/bookmarks"),
                arrayOf("url", "title", "created"), null, null, null)?.use {
                while (it.moveToNext()) {
                    val url = it.getString(0) ?: continue
                    val titleVal = it.getString(1) ?: ""
                    val timestamp = try { it.getLong(2) } catch (e: Exception) { System.currentTimeMillis() }
                    history.put(JSONObject().apply {
                        put("url", url); put("title", titleVal); put("browser", "Chrome")
                        put("timestamp", dateFormat.format(Date(timestamp)))
                    })
                }
            }
        } catch (e: Exception) { /* Chrome access restricted */ }
        try {
            contentResolver.query(Uri.parse("content://browser/bookmarks"),
                arrayOf("url", "title", "created"), null, null, null)?.use {
                while (it.moveToNext()) {
                    val url = it.getString(0) ?: continue
                    val titleVal = it.getString(1) ?: ""
                    val timestamp = try { it.getLong(2) } catch (e: Exception) { System.currentTimeMillis() }
                    history.put(JSONObject().apply {
                        put("url", url); put("title", titleVal); put("browser", "Default")
                        put("timestamp", dateFormat.format(Date(timestamp)))
                    })
                }
            }
        } catch (e: Exception) { /* Default browser access restricted */ }
        return history
    }

    private fun handleScreenshotRequest() {
        val intent = Intent("com.parentmonitor.TAKE_SCREENSHOT")
        sendBroadcast(intent)
    }

    private fun handleCameraRequest(cameraType: String) {
        val intent = Intent(this, CameraCaptureService::class.java)
        intent.putExtra("camera_type", cameraType)
        startService(intent)
    }

    private fun sendToServer(path: String, body: JSONObject): JSONObject? {
        val serverUrl = prefs.getString("server_url", "") ?: return null
        val apiKey = prefs.getString("api_key", "") ?: return null
        if (serverUrl.isEmpty() || apiKey.isEmpty()) return null
        return try {
            val url = URL("$serverUrl$path")
            val conn = url.openConnection() as HttpURLConnection
            conn.requestMethod = "POST"
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("X-API-Key", apiKey)
            conn.setRequestProperty("Bypass-Tunnel-Reminder", "true")
            conn.doOutput = true; conn.connectTimeout = 5000; conn.readTimeout = 5000
            OutputStreamWriter(conn.outputStream).use { it.write(body.toString()) }
            val responseCode = conn.responseCode
            if (responseCode == 200) {
                val responseBody = BufferedReader(InputStreamReader(conn.inputStream)).use { it.readText() }
                conn.disconnect()
                JSONObject(responseBody)
            } else {
                conn.disconnect()
                null
            }
        } catch (e: Exception) { e.printStackTrace(); null }
    }

    private fun getContactName(phoneNumber: String): String {
        if (phoneNumber.isEmpty()) return ""
        return try {
            val uri = Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(phoneNumber))
            contentResolver.query(uri, arrayOf(ContactsContract.PhoneLookup.DISPLAY_NAME), null, null, null)?.use {
                if (it.moveToFirst()) it.getString(0) else ""
            } ?: ""
        } catch (e: Exception) { "" }
    }
}
