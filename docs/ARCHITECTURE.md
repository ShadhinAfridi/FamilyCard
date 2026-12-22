# 🏛️ FamilyCard System Architecture

The **FamilyCard NID AI Scanner & Auto-Filler** system is an end-to-end, multi-tier automation platform engineered to streamline national identity document processing and data entry for Bangladesh's **Family Card (ফ্যামিলি কার্ড)** social safety-net program on [fc.bhata.gov.bd](https://fc.bhata.gov.bd/online-application-family-card).

It eliminates the requirement for laptops, high-spec computers, or manual transcription in the field by enabling rapid OCR, cross-device room pairing, AI-driven form auto-completion, and real-time validation across smartphones and locked Android tablets.

---

## 1. High-Level Architectural Overview

The system bridges three primary actor environments through a dual-channel real-time synchronization layer:

```mermaid
flowchart TD
    subgraph Client_Tier["Client & Capture Layer"]
        CA["📱 Mobile Companion Web App<br/>(Camera / Gallery / Crop UI)"]
        CB["📱 Chrome Mobile Bookmarklet<br/>(Zero-Install Loader on Tablet)"]
        CE["🧩 Chrome Extension (MV3)<br/>(Kiwi Browser / Desktop)"]
        CU["📜 Userscript Engine<br/>(Tampermonkey / Violentmonkey)"]
    end

    subgraph Sync_Tier["Real-Time Bridge & Transport Layer"]
        SIO["🔌 Socket.IO WebSocket Server<br/>(Node.js Express Bridge)"]
        CFW["⚡ Cloudflare Edge Worker<br/>(Global Serverless REST API)"]
        FST["🔥 Google Cloud Firestore REST<br/>(Serverless Peer-to-Peer Fallback)"]
    end

    subgraph AI_Tier["Intelligence & Processing Layer"]
        GEM["💎 Google Gemini AI<br/>(3.5 Flash-Lite / 3.8 Flash / 4 Argon)"]
        DSK["🐋 DeepSeek Flash AI<br/>(Ultra Low-Cost Off-Peak Engine)"]
        TRN["🔤 Deterministic Transliteration<br/>(Bengali ⇄ English Phonological Engine)"]
    end

    subgraph Target_Tier["Target Portal & Database"]
        GOV["🏛️ Bangladesh Gov Portal<br/>fc.bhata.gov.bd (Vuetify/Vue.js)"]
        FDB["🗄️ Firestore Central DB<br/>rajbari-city-app-16601 / questionbank-diu"]
    end

    CA -->|HTTP / Socket.io| SIO
    CA -->|HTTP REST| CFW
    CA -.->|Direct REST| FST

    CB -->|Direct DOM Injection| GOV
    CE -->|Content Script Injection| GOV
    CU -->|Userscript Injection| GOV

    CB <-->|Long-Poll / Meta-Check| CFW
    CE <-->|Socket.IO & Long-Poll| SIO
    CE <-->|Edge API Sync| CFW
    CB -.->|Fallback Sync| FST

    SIO --> GEM
    SIO --> DSK
    SIO --> TRN

    CFW --> GEM
    CFW --> DSK
    CFW --> TRN

    SIO -->|Sync Completed Record| FDB
    CFW -->|Sync Completed Record| FDB
    CE -->|Direct Record Backup| FDB
    CB -->|Direct Record Backup| FDB
```

---

## 2. Core Components

### 2.1. Mobile Companion Web App (`/public/index.html`, `/app.js`)
- **Role**: Field scanning unit running on an enumerator's smartphone (iOS or Android).
- **Capabilities**:
  - Direct camera video stream integration with real-time aspect-ratio crop frames (ID Card format `mode-id` 85.6mm × 54mm, and A4 Certificate format `mode-a4`).
  - Client-side image downscaling and JPEG optimization (preserving DPI while reducing base64 payload to under 400KB).
  - Mode selection: NID (Smart/Old), Digital Birth Registration Certificate (BRC), or Automatic Detection.
  - Operator controls for Religion, Marital Status, and manual Phone Number.
  - Real-time live room messenger for communicating field notes and mobile numbers between the scanner phone and data entry tablet.
  - Live cost tracking meter displaying USD and BDT estimates per 1,000 scans based on current time-of-day API pricing.

### 2.2. Chrome Bookmarklet Engine (`/bookmarklet/`)
- **Problem Solved**: Government-issued field tablets frequently possess locked Google Play Stores, disabled developer options, and strict MDM policies preventing APK installations or browser extension side-loading.
- **Architecture**:
  - **1-Line Loader Bookmarklet (`loader.min.js`)**: Executes network-first dynamic evaluation with a 2.6-second abort controller.
  - **Local Storage Cache**: Caches verified bundles under version keys (`fc_app_v19`, `fc_app_v18`, `fc_app_v15`). If offline, the cached bundle executes instantly.
  - **Zero-DOM Pollution**: Loads asynchronously into `fc.bhata.gov.bd`, binds to native Vue components, and injects a non-intrusive floating action bar (`#fc-floating-btn`).
  - **Userscript Alternative (`familycard.user.js`)**: Compatible with Tampermonkey/Violentmonkey on Firefox Android or Kiwi Browser.

### 2.3. Manifest V3 Browser Extension (`/extension/`)
- **Role**: Full-featured browser extension designed for Kiwi Browser (Android) and Chromium on Desktop/Laptops.
- **Architecture**:
  - `manifest.json`: Manifest V3 specification with `declarativeNetRequest`, `storage`, and active tab permissions.
  - `background.js`: Persistent background service worker managing connection states and extension badge counters.
  - `content.js`: Form automation brain exceeding 8,000 lines, implementing field observers, Vuetify select dispatchers, and input guards.
  - `popup.html` / `popup.js`: Quick configuration panel for default room pairing, server endpoints, and API keys.

### 2.4. Hybrid Backend Services
The architecture implements a triple-redundant backend to ensure zero downtime in remote rural areas with unstable connectivity:

1. **Local / Node.js Server (`/server/server.js`)**:
   - Express 4.x + Socket.IO 4.8.
   - Handles low-latency local area network (LAN) websocket events when field teams share an offline mobile hotspot.
   - Hosts Gemini 3.5/3.8 and DeepSeek API proxies, error log collectors, and room routing.

2. **Cloudflare Serverless Edge Worker (`/cloudflare/worker.js`)**:
   - Deployed on Cloudflare Pages / Workers (`https://familycard.afridi.app` and `https://familycard-10n.pages.dev`).
   - Hosts the production APIs and shared Cloudflare R2 persistence for applications, cards, houses, rooms, pairing sessions, and OCR limits.

3. **Production Node.js API Proxy**:
   - When `NODE_ENV=production`, protected Node API requests require `FC_EDGE_API_ORIGIN` and are forwarded to the Worker; the Node process does not use a local JSON store as the production source of truth.
   - Cloudflare Worker secrets configure per-room collector tokens (`FC_COLLECTOR_ROOM_TOKENS`) and the separate admin token (`FC_ADMIN_TOKEN`).

---

## 3. Communication & Synchronization Protocols

### 3.1. Room-Based Pairing, Draft Sync & Queue Lifecycle
The main web app and clone app (`/online-application-family-card/`) pair a device by exchanging a room collector token or single-use pairing code (`5`-minute expiry, via `#pair=CODE` URL hash) for an eight-hour, room-scoped session persisted in origin-scoped `localStorage` (`fc_device_session_v1:<room>`). The bookmarklet can pair directly with a room token or consume a one-use code. Room tokens and device sessions are never added to share links, URL hashes are stripped after redemption, and a room-only link does not grant access. The default room remains `FC-101`.

```mermaid
sequenceDiagram
    autonumber
    actor Collector as Field Collector (Clone App)
    participant Clone as Clone App UI & Local Store
    participant IDB as IndexedDB (Media & Outbox)
    participant Edge as Cloudflare Worker / Node API
    participant Store as R2 / Local JSON Store
    actor Tablet as Operator (Bookmarklet on Portal)

    Note over Collector,Store: 1. Room Pairing & Session Hydration
    Collector->>Clone: Enter room token or open #pair=CODE invite link
    alt Direct device connect
        Clone->>Edge: POST /api/pairing-code (x-collector-token)
        Edge->>Store: Store single-use 5m pairing code
        Clone->>Edge: GET /api/pairing-code?code=CODE
    else Invite link with #pair=CODE
        Clone->>Edge: GET /api/pairing-code?code=CODE
    end
    Edge->>Store: Consume code; persist hashed session token
    Edge-->>Clone: Return 8h room-scoped sessionToken
    Clone->>Clone: Save fc_device_session_v1:<room> & strip URL hash
    Clone->>Edge: Refresh /api/collectors, /api/applications & /api/events-ticket
    Clone->>Edge: Open SSE /api/events?ticket=...

    Note over Collector,IDB: 2. Survey Capture, Reactive DAG & Scoped Draft Sync
    Collector->>Clone: Scan NID/BRC or edit Steps 1, 2, 2A, 3, 4, 5, 8
    Clone->>Edge: POST /api/survey-timer (start / resume)
    opt Document OCR Scan
        Clone->>Edge: POST /api/ocr-nid (DeepSeek Flash primary, Gemini fallback)
        Edge-->>Clone: Normalized bilingual JSON & OCR warnings
    end
    Clone->>Clone: Evaluate FC_HOUSEHOLD_DAG & Supervisor Pre-Check
    Clone->>Clone: Auto-save form JSON to room/collector-scoped localStorage
    Clone->>IDB: Persist compressed photos & offline backups

    Note over Collector,Tablet: 3. Queue Submission, Bookmarklet Claim & Needs-Fix Loop
    alt Online Submit
        Collector->>Clone: Click "বুকমার্কলেটে পাঠান" (queued)
        Clone->>Edge: POST /api/applications (queue_status=queued)
        Edge->>Store: Guard against overwriting submitted, locked, or queued apps
        Edge-->>Clone: 200 OK (appId + mediaSaved)
        Edge-->>Tablet: Push SSE delta (application_queued)
    else Offline Submit
        Clone->>IDB: Save queued payload to offline_outbox
        Clone-->>Collector: Show offline outbox confirmation
        Note over Clone,Edge: Auto-flush when navigator.onLine returns
    end

    Tablet->>Edge: Claim queue item in same room (action=claim)
    Edge->>Store: Update status=in_progress with 15m lock (CAS)
    alt Operator finds issue and returns form
        Tablet->>Edge: POST /api/applications (action=needs_fix, fixNote)
        Edge-->>Clone: Push SSE delta (application_status)
        Clone-->>Collector: Show needs_fix banner & quick-load button
        Collector->>Clone: Open form, fix fields & resubmit to queued
    else Operator completes portal submission
        Tablet->>Tablet: Detect Portal Tab & Trigger Reactive Auto-Fill
        Tablet->>Edge: POST /api/applications (action=submitted, govFamilyId)
        Edge-->>Clone: Push SSE delta (application_status)
        Clone-->>Collector: Show submitted banner & prompt New Form
    end
```

### 3.2. Heartbeat & Presence Tracking
- Every active participant generates a persistent client ID (e.g. `web_xxxxxx` for companion, `bkm_xxxxxx` for bookmarklet, `ext_xxxxxx` for extension).
- Every 4–8 seconds, peers report heartbeat stamps to the room channel metadata document.
- Inactive peers are marked offline if `Date.now() - lastSeen > 25000ms`, updating the UI presence pill in real time.

---

## 4. Resilience, Offline Caching & Failover Matrix

| Failure Mode | Detection Mechanism | Automated Failover Route | User Impact |
| :--- | :--- | :--- | :--- |
| **Node.js Server Offline** | Socket.IO disconnect event | Automatic switch to Cloudflare Edge API (`/api/ocr-nid`) | Zero impact; transparent to operator |
| **Edge Server Degraded** | HTTP 5xx / 404 response | Direct fallback to Google Firestore REST channels | Seamless fallback; polling interval adjusts to 3s |
| **Internet Intermittent** | AbortController 2.6s timeout | Bookmarklet loads from `localStorage` (`fc_app_v19`) | Portal injection continues without reload |
| **AI Model Rate Limit (429)** | API response code `RESOURCE_EXHAUSTED` | Automatic failover: Gemini 3.5 Lite ➔ 3.8 Flash ➔ DeepSeek Flash | Scan completes with secondary engine |
| **DeepSeek Peak Hours** | UTC schedule evaluation | Auto-switches to Gemini Flash-Lite to avoid surge rates | Maximizes cost-efficiency |
| **Field Dom Mutation** | Vuetify reactive model drop | Polling watchers re-trigger input events (`input`, `change`, `blur`) | Form entries persist across step switches |

---

## 5. Security & Isolation Architecture

1. **Scoped API Authorization**:
   - Protected APIs fail closed unless the request has an admin token, a matching per-room collector token, or an unexpired device session scoped to the requested room.
   - Pairing codes are one-use and short-lived; only hashed session tokens are persisted. Device sessions are kept in tab session storage and expire after eight hours.
   - OCR requests have a 5 MB body limit and a per-IP, per-room hourly rate limit.

2. **Cross-Origin Resource Sharing (CORS)**:
   - Configured via `firebase.json` and Cloudflare Worker headers (`Access-Control-Allow-Origin: *`) to allow safe injection inside `fc.bhata.gov.bd` frames without cross-origin script blocking.

3. **Firestore Security Rules (`firestore.rules`)**:
   - Granular document matching restricted to collections `family_cards`, `room_channels`, and `fc_error_logs`.
   - Wildcard document write denials for administrative database paths (`match /{document=**} { allow read, write: if false; }`).

4. **Input Sanitization & Reactive Protection**:
   - All string injections run through `escapeHtml()` and Bengali-to-English numeral normalization routines.
   - User edits made manually on the portal form are guarded: automated scripts do not overwrite fields already typed by the human operator unless explicitly commanded via "পুনরায় পূরণ করুন" (Refill).
