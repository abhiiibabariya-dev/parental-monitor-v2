package com.parentmonitor

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.hardware.camera2.*
import android.media.ImageReader
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.*
import java.util.concurrent.Executors

class CameraCaptureService : Service() {

    private var cameraDevice: CameraDevice? = null
    private var imageReader: ImageReader? = null
    private var backgroundThread: HandlerThread? = null
    private var backgroundHandler: Handler? = null
    private val executor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private lateinit var prefs: android.content.SharedPreferences
    private var useFrontCamera = false

    companion object {
        private const val CHANNEL_ID = "camera_capture_channel"
        private const val NOTIFICATION_ID = 3
        private const val CHECK_INTERVAL_MS = 15000L
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        prefs = getSharedPreferences("parent_monitor", MODE_PRIVATE)
        startBackgroundThread()
        startForegroundNotification()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        scheduleRequestCheck()
        return START_STICKY
    }

    override fun onDestroy() {
        super.onDestroy()
        mainHandler.removeCallbacksAndMessages(null)
        closeCamera()
        stopBackgroundThread()
    }

    private fun startForegroundNotification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL_ID, "Camera Service", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Camera monitoring service"; setShowBadge(false)
            }
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(channel)
        }
        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Family Safety").setContentText("Camera service active")
            .setSmallIcon(android.R.drawable.ic_dialog_info).setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW).build()

        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)
        } else { startForeground(NOTIFICATION_ID, notification) }
    }

    private fun startBackgroundThread() {
        backgroundThread = HandlerThread("CameraBackground").also { it.start() }
        backgroundHandler = Handler(backgroundThread!!.looper)
    }

    private fun stopBackgroundThread() {
        backgroundThread?.quitSafely()
        try { backgroundThread?.join(); backgroundThread = null; backgroundHandler = null }
        catch (e: InterruptedException) { e.printStackTrace() }
    }

    private fun scheduleRequestCheck() {
        mainHandler.postDelayed(object : Runnable {
            override fun run() {
                if (prefs.getBoolean("monitoring_active", false)) {
                    executor.execute { checkForCameraRequests() }
                    mainHandler.postDelayed(this, CHECK_INTERVAL_MS)
                }
            }
        }, CHECK_INTERVAL_MS)
    }

    private fun checkForCameraRequests() {
        val serverUrl = prefs.getString("server_url", "") ?: return
        val apiKey = prefs.getString("api_key", "") ?: return
        if (serverUrl.isEmpty() || apiKey.isEmpty()) return
        try {
            val url = URL("$serverUrl/api/sync/camera-requests")
            val conn = url.openConnection() as HttpURLConnection
            conn.requestMethod = "GET"
            conn.setRequestProperty("X-API-Key", apiKey)
            conn.setRequestProperty("Bypass-Tunnel-Reminder", "true")
            conn.connectTimeout = 10000; conn.readTimeout = 10000
            if (conn.responseCode == 200) {
                val response = conn.inputStream.bufferedReader().readText()
                val json = JSONObject(response)
                if (json.optBoolean("pending", false)) {
                    useFrontCamera = json.optString("camera", "back") == "front"
                    capturePhoto()
                }
            }
            conn.disconnect()
        } catch (e: Exception) { e.printStackTrace() }
    }

    private fun capturePhoto() {
        if (ContextCompat.checkSelfPermission(this, android.Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) return
        val cameraManager = getSystemService(Context.CAMERA_SERVICE) as CameraManager
        val cameraId = getCameraId(cameraManager) ?: return
        try {
            val characteristics = cameraManager.getCameraCharacteristics(cameraId)
            val map = characteristics.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP) ?: return
            val sizes = map.getOutputSizes(ImageFormat.JPEG)
            val size = sizes.firstOrNull { it.width <= 1280 && it.height <= 960 } ?: sizes.lastOrNull() ?: return

            imageReader = ImageReader.newInstance(size.width, size.height, ImageFormat.JPEG, 1)
            imageReader?.setOnImageAvailableListener({ reader ->
                val image = reader.acquireLatestImage() ?: return@setOnImageAvailableListener
                try {
                    val buffer = image.planes[0].buffer
                    val bytes = ByteArray(buffer.remaining()); buffer.get(bytes); image.close()
                    val sensorOrientation = characteristics.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 0
                    val rotatedBytes = rotateJpegIfNeeded(bytes, sensorOrientation)
                    executor.execute { uploadPhoto(rotatedBytes) }
                } catch (e: Exception) { e.printStackTrace(); image.close() }
                finally { closeCamera() }
            }, backgroundHandler)

            cameraManager.openCamera(cameraId, object : CameraDevice.StateCallback() {
                override fun onOpened(camera: CameraDevice) { cameraDevice = camera; createCaptureSession() }
                override fun onDisconnected(camera: CameraDevice) { camera.close(); cameraDevice = null }
                override fun onError(camera: CameraDevice, error: Int) { camera.close(); cameraDevice = null }
            }, backgroundHandler)
        } catch (e: Exception) { e.printStackTrace() }
    }

    private fun getCameraId(cameraManager: CameraManager): String? {
        val facing = if (useFrontCamera) CameraCharacteristics.LENS_FACING_FRONT else CameraCharacteristics.LENS_FACING_BACK
        for (id in cameraManager.cameraIdList) {
            if (cameraManager.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING) == facing) return id
        }
        return cameraManager.cameraIdList.firstOrNull()
    }

    private fun createCaptureSession() {
        val camera = cameraDevice ?: return; val reader = imageReader ?: return
        try {
            camera.createCaptureSession(listOf(reader.surface), object : CameraCaptureSession.StateCallback() {
                override fun onConfigured(session: CameraCaptureSession) {
                    try {
                        val captureRequest = camera.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE).apply {
                            addTarget(reader.surface)
                            set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_AUTO)
                            set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON)
                        }
                        session.capture(captureRequest.build(), null, backgroundHandler)
                    } catch (e: Exception) { e.printStackTrace() }
                }
                override fun onConfigureFailed(session: CameraCaptureSession) { closeCamera() }
            }, backgroundHandler)
        } catch (e: Exception) { e.printStackTrace() }
    }

    private fun rotateJpegIfNeeded(jpegBytes: ByteArray, sensorOrientation: Int): ByteArray {
        if (sensorOrientation == 0) return jpegBytes
        return try {
            val bitmap = BitmapFactory.decodeByteArray(jpegBytes, 0, jpegBytes.size)
            val matrix = Matrix().apply { postRotate(sensorOrientation.toFloat()) }
            val rotated = Bitmap.createBitmap(bitmap, 0, 0, bitmap.width, bitmap.height, matrix, true)
            if (rotated != bitmap) bitmap.recycle()
            val stream = ByteArrayOutputStream()
            rotated.compress(Bitmap.CompressFormat.JPEG, 70, stream); rotated.recycle()
            stream.toByteArray()
        } catch (e: Exception) { e.printStackTrace(); jpegBytes }
    }

    private fun uploadPhoto(jpegBytes: ByteArray) {
        val base64Image = Base64.encodeToString(jpegBytes, Base64.NO_WRAP)
        val dateFormat = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US)
        sendToServer("/api/sync/camera", JSONObject().apply {
            put("image", base64Image)
            put("camera", if (useFrontCamera) "front" else "back")
            put("timestamp", dateFormat.format(Date()))
        })
    }

    private fun closeCamera() {
        cameraDevice?.close(); cameraDevice = null; imageReader?.close(); imageReader = null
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
