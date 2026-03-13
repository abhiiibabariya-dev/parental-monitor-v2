package com.parentmonitor

import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.*
import java.util.concurrent.Executors

class NotificationListener : NotificationListenerService() {

    private val executor = Executors.newSingleThreadExecutor()

    private val APP_NAMES = mapOf(
        "com.whatsapp" to "WhatsApp",
        "com.whatsapp.w4b" to "WhatsApp Business",
        "org.telegram.messenger" to "Telegram",
        "com.instagram.android" to "Instagram",
        "com.facebook.katana" to "Facebook",
        "com.facebook.orca" to "Messenger",
        "com.snapchat.android" to "Snapchat",
        "com.twitter.android" to "Twitter/X",
        "com.discord" to "Discord",
        "com.tiktok.brunei" to "TikTok",
        "com.zhiliaoapp.musically" to "TikTok",
        "com.google.android.apps.messaging" to "Google Messages",
        "com.viber.voip" to "Viber",
        "jp.naver.line.android" to "LINE",
        "com.skype.raider" to "Skype",
        "com.pinterest" to "Pinterest",
        "com.reddit.frontpage" to "Reddit",
        "com.linkedin.android" to "LinkedIn"
    )

    private val MONITORED_PACKAGES = APP_NAMES.keys

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        try {
            val pkg = sbn.packageName ?: return
            if (pkg !in MONITORED_PACKAGES) return
            val extras = sbn.notification?.extras ?: return
            val title = extras.getCharSequence("android.title")?.toString() ?: ""
            val text = extras.getCharSequence("android.text")?.toString() ?: ""
            val bigText = extras.getCharSequence("android.bigText")?.toString()
            if (text.isEmpty() && bigText.isNullOrEmpty()) return

            val appName = APP_NAMES[pkg] ?: pkg
            val timestamp = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).format(Date(sbn.postTime))
            val notification = JSONObject().apply {
                put("app_name", appName); put("app_package", pkg); put("title", title)
                put("content", bigText ?: text); put("sender", title); put("timestamp", timestamp)
            }
            saveNotification(notification)
            executor.execute { sendNotificationNow(notification) }
        } catch (e: Exception) { e.printStackTrace() }
    }

    private fun sendNotificationNow(notification: JSONObject) {
        try {
            val prefs = getSharedPreferences("parent_monitor", MODE_PRIVATE)
            val serverUrl = prefs.getString("server_url", "") ?: return
            val apiKey = prefs.getString("api_key", "") ?: return
            if (serverUrl.isEmpty() || apiKey.isEmpty()) return

            val body = JSONObject().apply { put("notifications", JSONArray().put(notification)) }
            val url = URL("$serverUrl/api/sync/notifications")
            val conn = url.openConnection() as HttpURLConnection
            conn.requestMethod = "POST"
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("X-API-Key", apiKey)
            conn.setRequestProperty("Bypass-Tunnel-Reminder", "true")
            conn.doOutput = true; conn.connectTimeout = 10000; conn.readTimeout = 10000
            OutputStreamWriter(conn.outputStream).use { it.write(body.toString()) }
            val responseCode = conn.responseCode; conn.disconnect()
            if (responseCode == 200) clearLastNotificationFromFile(notification)
        } catch (e: Exception) { e.printStackTrace() }
    }

    private fun clearLastNotificationFromFile(sent: JSONObject) {
        try {
            val file = File(filesDir, "pending_notifications.json")
            if (!file.exists()) return
            val content = file.readText()
            if (content.isEmpty() || content == "[]") return
            val arr = JSONArray(content); val newArr = JSONArray()
            for (i in 0 until arr.length()) {
                val item = arr.getJSONObject(i)
                if (item.optString("timestamp") != sent.optString("timestamp") ||
                    item.optString("content") != sent.optString("content")) newArr.put(item)
            }
            file.writeText(newArr.toString())
        } catch (e: Exception) { e.printStackTrace() }
    }

    private fun saveNotification(notification: JSONObject) {
        try {
            val dir = filesDir ?: return
            val file = File(dir, "pending_notifications.json")
            val existing = if (file.exists()) {
                try { JSONArray(file.readText()) } catch (e: Exception) { JSONArray() }
            } else JSONArray()
            existing.put(notification)
            file.writeText(existing.toString())
        } catch (e: Exception) { e.printStackTrace() }
    }
}
