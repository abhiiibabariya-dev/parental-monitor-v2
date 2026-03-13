package com.parentmonitor

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Base64
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.*
import java.util.concurrent.Executors

class ScreenCaptureService : Service() {

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private val executor = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var prefs: android.content.SharedPreferences

    companion object {
        private const val CHANNEL_ID = "screen_capture_channel"
        private const val NOTIFICATION_ID = 2
        private const val CAPTURE_INTERVAL_MS = 30000L
        var resultCode: Int = 0
        var resultData: Intent? = null
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        prefs = getSharedPreferences("parent_monitor", MODE_PRIVATE)
        startForegroundNotification()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (resultData == null) { stopSelf(); return START_NOT_STICKY }
        val projectionManager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        mediaProjection = projectionManager.getMediaProjection(resultCode, resultData!!)
        if (mediaProjection == null) { stopSelf(); return START_NOT_STICKY }
        startCapturing()
        schedulePeriodicCapture()
        return START_STICKY
    }

    override fun onDestroy() {
        super.onDestroy()
        handler.removeCallbacksAndMessages(null)
        virtualDisplay?.release(); imageReader?.close(); mediaProjection?.stop()
    }

    private fun startForegroundNotification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, "Screen Capture", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Screen monitoring service"; setShowBadge(false)
            }
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(channel)
        }
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Family Safety").setContentText("Screen monitoring active")
            .setSmallIcon(android.R.drawable.ic_dialog_info).setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW).build()

        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else { startForeground(NOTIFICATION_ID, notification) }
    }

    private fun startCapturing() {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION") wm.defaultDisplay.getMetrics(metrics)
        imageReader = ImageReader.newInstance(metrics.widthPixels, metrics.heightPixels, PixelFormat.RGBA_8888, 2)
        virtualDisplay = mediaProjection?.createVirtualDisplay("ScreenCapture",
            metrics.widthPixels, metrics.heightPixels, metrics.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, imageReader!!.surface, null, handler)
    }

    private fun schedulePeriodicCapture() {
        handler.postDelayed(object : Runnable {
            override fun run() {
                if (prefs.getBoolean("monitoring_active", false)) {
                    executor.execute { captureAndUpload() }
                    executor.execute { checkForScreenshotRequests() }
                    handler.postDelayed(this, CAPTURE_INTERVAL_MS)
                }
            }
        }, CAPTURE_INTERVAL_MS)
        handler.postDelayed({ executor.execute { captureAndUpload() } }, 2000)
    }

    private fun captureAndUpload() {
        try {
            val image = imageReader?.acquireLatestImage() ?: return
            val planes = image.planes; val buffer = planes[0].buffer
            val pixelStride = planes[0].pixelStride; val rowStride = planes[0].rowStride
            val rowPadding = rowStride - pixelStride * image.width
            val bitmap = Bitmap.createBitmap(image.width + rowPadding / pixelStride, image.height, Bitmap.Config.ARGB_8888)
            bitmap.copyPixelsFromBuffer(buffer); image.close()
            val croppedBitmap = Bitmap.createBitmap(bitmap, 0, 0, image.width, image.height)
            if (croppedBitmap != bitmap) bitmap.recycle()
            val stream = ByteArrayOutputStream()
            croppedBitmap.compress(Bitmap.CompressFormat.JPEG, 60, stream); croppedBitmap.recycle()
            val base64Image = Base64.encodeToString(stream.toByteArray(), Base64.NO_WRAP)
            val dateFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US)
            sendToServer("/api/sync/screenshot", JSONObject().apply {
                put("image", base64Image); put("timestamp", dateFormat.format(Date()))
            })
        } catch (e: Exception) { e.printStackTrace() }
    }

    private fun checkForScreenshotRequests() {
        val serverUrl = prefs.getString("server_url", "") ?: return
        val apiKey = prefs.getString("api_key", "") ?: return
        if (serverUrl.isEmpty() || apiKey.isEmpty()) return
        try {
            val url = URL("$serverUrl/api/sync/screenshot-requests")
            val conn = url.openConnection() as HttpURLConnection
            conn.requestMethod = "GET"
            conn.setRequestProperty("X-API-Key", apiKey)
            conn.setRequestProperty("Bypass-Tunnel-Reminder", "true")
            conn.connectTimeout = 10000; conn.readTimeout = 10000
            if (conn.responseCode == 200) {
                val response = conn.inputStream.bufferedReader().readText()
                if (JSONObject(response).optBoolean("pending", false)) captureAndUpload()
            }
            conn.disconnect()
        } catch (e: Exception) { e.printStackTrace() }
    }

    private fun sendToServer(path: String, body: JSONObject): Boolean {
        val serverUrl = prefs.getString("server_url", "") ?: return false
        val apiKey = prefs.getString("api_key", "") ?: return false
        if (serverUrl.isEmpty() || apiKey.isEmpty()) return false
        return try {
            val url = URL("$serverUrl$path")
            val conn = url.openConnection() as HttpURLConnection
            conn.requestMethod = "POST"
            conn.setRequestProperty("Content-Type", "application/json")
            conn.setRequestProperty("X-API-Key", apiKey)
            conn.setRequestProperty("Bypass-Tunnel-Reminder", "true")
            conn.doOutput = true; conn.connectTimeout = 15000; conn.readTimeout = 15000
            OutputStreamWriter(conn.outputStream).use { it.write(body.toString()) }
            val responseCode = conn.responseCode; conn.disconnect(); responseCode == 200
        } catch (e: Exception) { e.printStackTrace(); false }
    }
}
