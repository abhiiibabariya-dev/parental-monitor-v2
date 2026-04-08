<h1 align="center">GuardianView - Parental Monitor v2</h1>

<p align="center">
  <img src="https://img.shields.io/badge/Kotlin-Android-7F52FF?style=for-the-badge&logo=kotlin&logoColor=white" />
  <img src="https://img.shields.io/badge/Node.js-Backend-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" />
  <img src="https://img.shields.io/badge/Express-API-000000?style=for-the-badge&logo=express&logoColor=white" />
</p>

<p align="center"><b>Enhanced parental monitoring app with real-time sync, camera streaming, and web dashboard</b></p>

---

## Overview

**GuardianView** is the improved v2 of the parental monitoring platform. Features a Kotlin Android app with background services, a Node.js/Express backend API, and a responsive web dashboard for real-time monitoring.

## Architecture

```
┌──────────────────┐     ┌──────────────────┐     ┌──────────────────┐
│   Android App    │────▶│   Node.js API    │────▶│  Web Dashboard   │
│   (Kotlin)       │     │   (Express)      │     │  (JavaScript)    │
│                  │     │                  │     │                  │
│ - Camera Capture │     │ - Auth (JWT)     │     │ - Live Feed      │
│ - Notifications  │     │ - Data Storage   │     │ - Activity Logs  │
│ - App Tracking   │     │ - API Routes     │     │ - Controls       │
│ - Screen Capture │     │ - CORS           │     │                  │
│ - Boot Start     │     │                  │     │                  │
└──────────────────┘     └──────────────────┘     └──────────────────┘
```

## Features

- **Real-time camera streaming** with front/back camera support
- **App install monitoring** -- tracks new installations
- **Notification capture** -- logs device notifications
- **Screen capture service** -- periodic screenshots
- **Auto-start on boot** -- reliable background operation
- **Sync service** -- threaded data synchronization
- **JWT authentication** -- secure API access
- **Web dashboard** -- responsive monitoring interface

## What's New in v2

- Improved camera capture with threading (~20 FPS)
- JWT-based authentication with bcrypt
- Enhanced sync service reliability
- Cleaner API architecture
- Better error handling and logging

## Tech Stack

| Component | Technology |
|-----------|-----------|
| Mobile App | Kotlin (Android) |
| Backend | Node.js, Express.js |
| Auth | JWT, bcrypt |
| Database | sql.js |
| Dashboard | HTML/CSS/JavaScript |
| Security | CORS, encrypted tokens |

## Quick Start

### Backend

```bash
cd backend
npm install
node server.js
```

### Dashboard

```bash
cd dashboard
# Open app.js or serve with any static server
```

### Android App

Open the `android/` directory in Android Studio and build.

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
