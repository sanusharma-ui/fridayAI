# Friday Assistant

A full-stack, **BYOK (Bring Your Own Key)** personal AI assistant and on-device phone controller built with **React Native (Expo)** and a **Node.js + Express + Groq** backend.

Friday goes beyond plain text chat: it runs a multi-round tool-calling loop with **23 built-in tools** to manage your local SQLite Vault & hisaab, search your phonebook, prepare calls/messages/UPI payments via safe confirmation cards, set alarms/timers/reminders, launch apps, navigate with Maps, analyze screenshots, and search the live web.

---

## Key Features

### 1. On-Device Phone Control & 23 AI Tools
- **Contacts, SQLite Vault & Hisaab (7 tools):**
  - Search both Friday's local SQLite Vault and your native device phonebook with paginated results.
  - Save/update contacts, relationships, birthdays, UPI IDs, bills, notes, and *hisaab/udhaar* (payable/receivable) records.
  - Save new contacts directly into the system phonebook (via confirmation card).
- **Confirmation-Gated Actions (5 tools):**
  - Displays tap-to-confirm action cards in chat before opening native apps for **Phone Calls**, **WhatsApp Messages**, **SMS Drafts**, **Email Drafts**, and **UPI Payments** (GPay, PhonePe, Paytm, BHIM).
- **Alarms, Timers, Reminders & Calendar (5 tools):**
  - Schedule one-time or daily repeating local notifications.
  - List or cancel scheduled reminders.
  - Set native Android Clock alarms and countdown timers.
  - Read upcoming phone calendar events and prepare new calendar events.
- **Navigation, App Launcher, System & Vision (5 tools):**
  - Open Google Maps / Apple Maps turn-by-turn navigation or place search (`driving`, `two-wheeler`, `walking`, `transit`).
  - Launch 30+ popular apps directly (WhatsApp, YouTube, Spotify, Blinkit, Zomato, Swiggy, Zepto, Uber, Ola, Rapido, IRCTC, Amazon, Flipkart, GPay, PhonePe, Paytm, etc.).
  - Read battery status, get/set/restore screen brightness, and open specific Android Settings panels (Wi-Fi, Bluetooth, Location, Display, Sound, Airplane, Mobile Data, Battery Saver, Storage, Apps, Security).
  - Read and copy to the phone clipboard.
  - Fetch the latest gallery photo or screenshot automatically for AI vision analysis.
- **Live Web Search (1 tool):**
  - Uses Tavily API (if configured in Settings) with automatic **DuckDuckGo + Wikipedia** free fallback.

### 2. Smart Performance & Token Efficiency
- **Token Budget Engine:** Choose between `balanced` and `custom` modes (`maxInputTokens`, `maxOutputTokens`, `maxHistoryTurns`, `toolPageSize`) to stay within Groq rate limits.
- **Smart Tool Routing & Dual System Prompts:** Attaches only relevant tool schemas per query and uses a lightweight prompt for normal chat.
- **Paginated Tool Outputs:** Large contact/memory/calendar lists are returned in compact pages (`hasMore`, `nextOffset`).

### 3. BYOK Security & OTA Auto-Updates
- **Encrypted On-Device Keys:** Groq and optional Tavily API keys are stored locally using `expo-secure-store` (never hardcoded in the app).
- **OTA Updates (`expo-updates`):** Checks for JS/UI updates on launch and displays an in-app restart banner (plus a manual **Check for Updates** card in Settings).
- **Pre-configured Cloud Backend:** Connects out of the box to `https://fridayai-urgq.onrender.com` (and auto-detects LAN backend in `__DEV__` mode).

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Mobile App (`mobile/`)** | Expo SDK 58, React Native 0.88, React 19, TypeScript, `expo-sqlite`, `expo-secure-store`, `expo-updates`, `expo-notifications`, `expo-calendar`, `expo-contacts`, `expo-media-library`, `expo-intent-launcher`, `expo-brightness`, `expo-battery`, `expo-clipboard` |
| **Backend (`backend/`)** | Node.js, Express, TypeScript, Groq API, Tavily + DuckDuckGo + Wikipedia search, `unpdf` |
| **Legacy Web UI (`app/`)** | Next.js dark-mode web frontend (earlier Colab + Ngrok setup) |

---

## Getting Started (Android APK)

1. Download **`Friday-Assistant-v1.0.0.apk`** from the [Releases](../../releases) page and install it on your Android device.
2. Open **Friday Assistant** and tap **Settings**.
3. Enter your **Groq API Key** (free at [console.groq.com](https://console.groq.com)) and tap **Verify & Save**.
4. *(Optional)* Add a **Tavily API Key** for enhanced web search, or leave it blank to use the built-in DuckDuckGo + Wikipedia fallback.

---

## Local Development

### 1. Backend (`backend/`)
```powershell
cd backend
npm install
Copy-Item .env.example .env
npm run dev
```
The server runs on `http://localhost:4000` by default.

**Available Endpoints:**
- `GET /api/health` — Server status and fallback key check
- `GET /api/models` — Available Groq text & vision models
- `POST /api/verify-key` — Validate a Groq API key
- `POST /api/verify-tavily-key` — Validate a Tavily API key
- `POST /api/web-search` — Web search endpoint
- `POST /api/chat` — Standard chat completion
- `POST /api/chat/stream` — SSE streaming chat & tool-calling endpoint

### 2. Mobile App (`mobile/`)
```powershell
cd mobile
npm install
npm start
```

**Typecheck:**
```powershell
npm --prefix backend run typecheck
npm --prefix mobile run typecheck
```

### 3. Building APK & Publishing OTA Updates
```powershell
cd mobile
# Build Android APK (preview profile)
eas build -p android --profile preview

# Push JS/UI/tool updates over-the-air without rebuilding APK
eas update --branch preview --message "Describe your update"
```

---

## Repository Structure

```text
friday-assistant/
├── backend/                  # Express + TypeScript API server (Groq, PDF, Web Search, Tool Schemas)
│   └── src/
│       ├── config.ts         # Prompts, default models, and curated model list
│       ├── index.ts          # Express app setup and route registration
│       ├── routes/           # /chat, /health, /models, /search
│       └── services/         # groq.ts, pdf.ts, toolsSchema.ts, webSearch.ts
├── mobile/                   # Expo React Native mobile app
│   ├── App.tsx               # Main chat screen, agent tool loop, and OTA update banner
│   ├── app.json              # Expo config, permissions, icons, splash, and EAS Updates
│   ├── eas.json              # EAS Build profiles (development, preview, production)
│   ├── assets/               # App icon, Android adaptive icon, and splash icon
│   └── src/
│       ├── components/       # Chat UI, Markdown/Code/Table renderers, ActionConfirmCard, Modals
│       ├── services/         # api.ts, appUpdater.ts, contactsDb.ts, device*.ts, toolExecutor.ts
│       └── theme/            # Dark theme colors and responsive helpers
├── app/                      # Legacy Next.js web frontend
├── components/               # Legacy web UI components
├── lib/                      # Legacy web storage & helpers
└── colab/                    # Earlier Colab backend notebook
```
