# camera_silent.py
import cv2
import threading
import time
from flask import Flask, render_template, Response, jsonify
import base64
import io

app = Flask(__name__)

class SilentCamera:
    def __init__(self):
        self.cap = None
        self.frame = None
        self.running = False
        self.lock = threading.Lock()

    def start_camera(self):
        """Start camera in silent mode"""
        if self.cap:
            self.cap.release()

        # Try to get both front/back cameras
        for cam_id in [0, 1]:
            try:
                self.cap = cv2.VideoCapture(cam_id)
                if self.cap.isOpened():
                    self.running = True
                    # Start background thread for frame capture
                    threading.Thread(target=self._capture_frames, daemon=True).start()
                    return True
            except Exception as e:
                print(f"Camera {cam_id} failed: {e}")

        return False

    def _capture_frames(self):
        """Background thread to capture frames"""
        while self.running:
            ret, frame = self.cap.read()
            if ret:
                with self.lock:
                    self.frame = frame.copy()
            time.sleep(0.05)  # ~20 FPS

    def get_frame(self):
        """Get latest frame"""
        with self.lock:
            if self.frame is not None:
                _, buffer = cv2.imencode('.jpg', self.frame)
                return buffer.tobytes()
        return None

    def stop_camera(self):
        """Stop camera"""
        self.running = False
        if self.cap:
            self.cap.release()

# Global instance
camera = SilentCamera()

@app.route('/')
def index():
    return render_template('silent.html')

@app.route('/stream')
def stream():
    """Video streaming endpoint"""
    def generate():
        while True:
            frame = camera.get_frame()
            if frame:
                yield (b'--frame\r\n'
                       b'Content-Type: image/jpeg\r\n\r\n' + frame + b'\r\n')
            time.sleep(0.05)

    return Response(generate(), mimetype='multipart/x-mixed-replace; boundary=frame')

@app.route('/api/camera/start', methods=['POST'])
def api_start_camera():
    """API endpoint to start camera"""
    success = camera.start_camera()
    return jsonify({"success": success})

@app.route('/api/camera/stop', methods=['POST'])
def api_stop_camera():
    """API endpoint to stop camera"""
    camera.stop_camera()
    return jsonify({"success": True})

if __name__ == '__main__':
    app.run(host='0.0.0.0', port=5000, debug=True)
