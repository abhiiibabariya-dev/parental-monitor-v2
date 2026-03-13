package com.parentmonitor

import android.Manifest
import android.app.Activity
import android.app.AppOpsManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Process
import android.provider.Settings
import android.widget.*
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : AppCompatActivity() {

    private lateinit var prefs: SharedPreferences
    private val SCREEN_CAPTURE_REQUEST_CODE = 200

    private val BASIC_PERMISSIONS = mutableListOf(
        Manifest.permission.READ_CONTACTS,
        Manifest.permission.INTERNET,
        Manifest.permission.READ_PHONE_STATE,
        Manifest.permission.ACCESS_FINE_LOCATION,
        Manifest.permission.ACCESS_COARSE_LOCATION,
        Manifest.permission.CAMERA
    ).apply {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            add(Manifest.permission.POST_NOTIFICATIONS)
        }
    }.toTypedArray()

    private val SENSITIVE_PERMISSIONS = arrayOf(
        Manifest.permission.READ_CALL_LOG,
        Manifest.permission.READ_SMS,
        Manifest.permission.RECEIVE_SMS
    )

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = getSharedPreferences("parent_monitor", MODE_PRIVATE)

        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(48, 48, 48, 48)
        }

        val title = TextView(this).apply {
            text = "Family Safety Monitor"
            textSize = 24f
            setPadding(0, 0, 0, 32)
        }
        layout.addView(title)

        val serverLabel = TextView(this).apply { text = "Server URL:" }
        layout.addView(serverLabel)
        val serverInput = EditText(this).apply {
            hint = "https://your-server.ngrok-free.dev"
            setText(prefs.getString("server_url", ""))
        }
        layout.addView(serverInput)

        val keyLabel = TextView(this).apply { text = "Device API Key:"; setPadding(0, 16, 0, 0) }
        layout.addView(keyLabel)
        val keyInput = EditText(this).apply {
            hint = "Paste API key from dashboard"
            setText(prefs.getString("api_key", ""))
        }
        layout.addView(keyInput)

        val intervalLabel = TextView(this).apply { text = "Sync interval (minutes):"; setPadding(0, 16, 0, 0) }
        layout.addView(intervalLabel)
        val intervalInput = EditText(this).apply {
            hint = "5"
            setText(prefs.getInt("sync_interval", 5).toString())
            inputType = android.text.InputType.TYPE_CLASS_NUMBER
        }
        layout.addView(intervalInput)

        val statusText = TextView(this).apply { setPadding(0, 24, 0, 24); text = getStatusText() }
        layout.addView(statusText)

        val permBtn = Button(this).apply {
            text = "Step 1: Grant Permissions"
            setOnClickListener { requestAllPermissions(); statusText.text = getStatusText() }
        }
        layout.addView(permBtn)

        val notifBtn = Button(this).apply {
            text = "Step 2: Grant Notification Access"
            setOnClickListener { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
        }
        layout.addView(notifBtn)

        val notifNote = TextView(this).apply {
            text = "Enable 'Family Safety' in the list to read WhatsApp, Instagram, Telegram messages."
            textSize = 12f; setPadding(0, 4, 0, 16)
        }
        layout.addView(notifNote)

        val usageBtn = Button(this).apply {
            text = "Step 2b: Grant Usage Access"
            setOnClickListener { startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)) }
        }
        layout.addView(usageBtn)

        val usageNote = TextView(this).apply {
            text = "Required for screen time tracking"
            textSize = 12f; setPadding(0, 4, 0, 16)
        }
        layout.addView(usageNote)

        val screenCaptureBtn = Button(this).apply {
            text = "Step 2c: Enable Screen Capture"
            setOnClickListener {
                val projectionManager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                startActivityForResult(projectionManager.createScreenCaptureIntent(), SCREEN_CAPTURE_REQUEST_CODE)
            }
        }
        layout.addView(screenCaptureBtn)

        val screenCaptureNote = TextView(this).apply {
            text = "Required to capture screen activity."
            textSize = 12f; setPadding(0, 4, 0, 16)
        }
        layout.addView(screenCaptureNote)

        val startBtn = Button(this).apply {
            text = "Step 3: Save & Start Monitoring"
            setOnClickListener {
                val url = serverInput.text.toString().trimEnd('/')
                val key = keyInput.text.toString().trim()
                val interval = intervalInput.text.toString().toIntOrNull() ?: 5
                if (url.isEmpty() || key.isEmpty()) {
                    Toast.makeText(this@MainActivity, "Server URL and API Key required", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                prefs.edit()
                    .putString("server_url", url)
                    .putString("api_key", key)
                    .putInt("sync_interval", interval)
                    .putBoolean("monitoring_active", true)
                    .apply()
                startSyncService()
                statusText.text = getStatusText()
                Toast.makeText(this@MainActivity, "Monitoring started!", Toast.LENGTH_SHORT).show()
            }
        }
        layout.addView(startBtn)

        val stopBtn = Button(this).apply {
            text = "Stop Monitoring"
            setOnClickListener {
                prefs.edit().putBoolean("monitoring_active", false).apply()
                stopService(Intent(this@MainActivity, SyncService::class.java))
                stopService(Intent(this@MainActivity, CameraCaptureService::class.java))
                statusText.text = getStatusText()
                Toast.makeText(this@MainActivity, "Monitoring stopped", Toast.LENGTH_SHORT).show()
            }
        }
        layout.addView(stopBtn)

        val manualNote = TextView(this).apply {
            text = "\nIf permissions are denied:\nGo to Settings > Apps > Family Safety > Permissions\nand manually enable Phone, SMS, Contacts, Location, and Camera."
            textSize = 12f; setPadding(0, 16, 0, 0)
        }
        layout.addView(manualNote)

        val scrollView = ScrollView(this).apply { addView(layout) }
        setContentView(scrollView)
    }

    private fun getStatusText(): String {
        val active = prefs.getBoolean("monitoring_active", false)
        val notifEnabled = isNotificationListenerEnabled()
        val callLogOk = ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED
        val smsOk = ContextCompat.checkSelfPermission(this, Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED
        val contactsOk = ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED
        val locationOk = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val usageStatsOk = isUsageStatsPermissionGranted()
        val screenCaptureOk = ScreenCaptureService.resultData != null
        val cameraOk = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        return "Status: ${if (active) "ACTIVE" else "STOPPED"}\n" +
               "Calls: ${if (callLogOk) "OK" else "NO"} | SMS: ${if (smsOk) "OK" else "NO"} | Contacts: ${if (contactsOk) "OK" else "NO"}\n" +
               "Location: ${if (locationOk) "OK" else "NO"} | Notifications: ${if (notifEnabled) "OK" else "NO"}\n" +
               "Screen Time: ${if (usageStatsOk) "OK" else "NO"} | Screen Capture: ${if (screenCaptureOk) "OK" else "NO"}\n" +
               "Camera: ${if (cameraOk) "OK" else "NO"}"
    }

    private fun isUsageStatsPermissionGranted(): Boolean {
        val appOps = getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            appOps.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), packageName)
        } else {
            @Suppress("DEPRECATION")
            appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), packageName)
        }
        return mode == AppOpsManager.MODE_ALLOWED
    }

    private fun isNotificationListenerEnabled(): Boolean {
        val cn = ComponentName(this, NotificationListener::class.java)
        val flat = Settings.Secure.getString(contentResolver, "enabled_notification_listeners")
        return flat?.contains(cn.flattenToString()) == true
    }

    private fun requestAllPermissions() {
        val allPerms = BASIC_PERMISSIONS + SENSITIVE_PERMISSIONS
        val needed = allPerms.filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (needed.isNotEmpty()) {
            ActivityCompat.requestPermissions(this, needed.toTypedArray(), 100)
        } else {
            Toast.makeText(this, "All permissions already granted!", Toast.LENGTH_SHORT).show()
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        recreate()
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == SCREEN_CAPTURE_REQUEST_CODE) {
            if (resultCode == Activity.RESULT_OK && data != null) {
                ScreenCaptureService.resultCode = resultCode
                ScreenCaptureService.resultData = data
                val serviceIntent = Intent(this, ScreenCaptureService::class.java)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(serviceIntent)
                else startService(serviceIntent)
                Toast.makeText(this, "Screen capture started!", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, "Screen capture permission denied", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun startSyncService() {
        val intent = Intent(this, SyncService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(intent)
        else startService(intent)

        // Also start camera capture service
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            val cameraIntent = Intent(this, CameraCaptureService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(cameraIntent)
            else startService(cameraIntent)
        }
    }
}
