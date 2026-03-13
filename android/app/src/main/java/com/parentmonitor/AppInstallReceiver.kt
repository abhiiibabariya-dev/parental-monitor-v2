package com.parentmonitor

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import org.json.JSONArray
import org.json.JSONObject
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.*
import java.util.concurrent.Executors

class AppInstallReceiver : BroadcastReceiver() {

    private val executor = Executors.newSingleThreadExecutor()

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_PACKAGE_ADDED && intent.action != Intent.ACTION_PACKAGE_REPLACED) return

        val packageName = intent.data?.schemeSpecificPart ?: return
        val appLabel = try {
            val appInfo = context.packageManager.getApplicationInfo(packageName, 0)
            context.packageManager.getApplicationLabel(appInfo).toString()
        } catch (e: Exception) { packageName }

        val dateFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US)
        val installedAt = dateFormat.format(Date())

        val prefs = context.getSharedPreferences("parent_monitor", Context.MODE_PRIVATE)
        val serverUrl = prefs.getString("server_url", "") ?: return
        val apiKey = prefs.getString("api_key", "") ?: return
        if (serverUrl.isEmpty() || apiKey.isEmpty()) return

        executor.execute {
            try {
                val install = JSONObject().apply {
                    put("app_name", appLabel); put("app_package", packageName); put("installed_at", installedAt)
                }
                val body = JSONObject().apply { put("installs", JSONArray().put(install)) }
                val url = URL("$serverUrl/api/sync/appinstalls")
                val conn = url.openConnection() as HttpURLConnection
                conn.requestMethod = "POST"
                conn.setRequestProperty("Content-Type", "application/json")
                conn.setRequestProperty("X-API-Key", apiKey)
                conn.setRequestProperty("Bypass-Tunnel-Reminder", "true")
                conn.doOutput = true; conn.connectTimeout = 10000; conn.readTimeout = 10000
                OutputStreamWriter(conn.outputStream).use { it.write(body.toString()) }
                conn.responseCode; conn.disconnect()
            } catch (e: Exception) { e.printStackTrace() }
        }
    }
}
