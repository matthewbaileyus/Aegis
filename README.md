<div align="center">
  <img src="docs/aegis-brand.png" alt="Aegis Desktop AI Assistant" width="380" />

  <h1>AEGIS</h1>
  <p><strong>A floating 3D desktop AI assistant with live voice, screen vision, desktop control, and multi-model switching — built with Tauri v2, Rust, React, and WebGL 2.</strong></p>

  <p>
    <a href="https://github.com/matthewbaileyus/Aegis/releases/latest"><img src="https://img.shields.io/github/v/release/matthewbaileyus/Aegis?style=flat-square&color=38bdf8&label=Release" alt="Latest Release" /></a>
    <a href="https://github.com/matthewbaileyus/Aegis/releases"><img src="https://img.shields.io/github/downloads/matthewbaileyus/Aegis/total?style=flat-square&color=a855f7&label=Downloads" alt="Total Downloads" /></a>
    <a href="https://github.com/matthewbaileyus/Aegis/releases/latest"><img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS-1e293b?style=flat-square" alt="Platforms" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="MIT License" /></a>
    <a href="https://github.com/matthewbaileyus/Aegis/stargazers"><img src="https://img.shields.io/github/stars/matthewbaileyus/Aegis?style=flat-square&color=f59e0b" alt="GitHub Stars" /></a>
  </p>

  <p>
    <a href="https://matthewbaileyus.github.io/Aegis/"><strong>Website &amp; Downloads</strong></a>
    &nbsp;•&nbsp;
    <a href="#quick-download-v013">Direct Installers</a>
    &nbsp;•&nbsp;
    <a href="#api-key-setup-free--paid">API Key Setup</a>
    &nbsp;•&nbsp;
    <a href="#how-to-use-aegis">How to Use</a>
  </p>
</div>

---

## Quick Download (v0.1.3)

| Platform | Recommended Installer | Alternative |
| --- | --- | --- |
| **Windows 10 / 11 (64-bit)** | [**Download `Aegis_0.1.3_x64-setup.exe`**](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.3/Aegis_0.1.3_x64-setup.exe) | [`Aegis_0.1.3_x64_en-US.msi`](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.3/Aegis_0.1.3_x64_en-US.msi) |
| **macOS Apple Silicon (M1 / M2 / M3 / M4)** | [**Download `Aegis_0.1.3_aarch64.dmg`**](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.3/Aegis_0.1.3_aarch64.dmg) | — |
| **macOS Intel (x64)** | [**Download `Aegis_0.1.3_x64.dmg`**](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.3/Aegis_0.1.3_x64.dmg) | — |

> All installers are also archived on the [**GitHub Releases**](https://github.com/matthewbaileyus/Aegis/releases) page. See [Download & Installation](#download--installation) below for first-launch notes.

---

## What Is Aegis?

**Aegis** is a lightweight, reactive, always-on-top AI companion that floats transparently on your desktop as an interactive **3D WebGL 2 Dust Orb** surrounded by **5 orbiting control moons**. Talk to it naturally hands-free, let it see your screen when you want help, ask it to open/organize apps or control media, upload files, or connect your own MCP tools—and switch between **Google Gemini**, **Anthropic Claude**, and **OpenAI ChatGPT**.

---

## Key Features & Functions

- **Interactive 3D Dust Orb & 3 Switchable AI Models**
  - **Double-click the center orb** to cycle seamlessly between:
    - **Google Gemini** *(Sky-Blue / Violet orb)* — Gemini Live real-time audio + vision + Google Search grounding
    - **Anthropic Claude** *(Terracotta / Amber orb)* — Claude Sonnet chat + code + tool use with HD or offline voices
    - **OpenAI ChatGPT** *(Emerald / Mint orb)* — OpenAI Realtime WebRTC voice (`gpt-realtime`) + `gpt-4o-mini` screen inspection
  - Real-time voice-reactive particle waves, glowing internal veins, and automatic 2D fallback if WebGL 2 is unavailable.
- **5 Orbiting Control Moons**
  - **Mic (Red when muted):** Mute/unmute hands-free voice listening at any time.
  - **Screen Vision + Desktop Control (Green when active):** 1-click toggle that lets Aegis visually inspect your monitor and interact with your desktop (click, type, scroll, open and close apps). Starts **OFF** on every launch for privacy.
  - **Upload Files (`+`):** Attach images, code, or documents to your live conversation; Aegis can also take screenshots and attach it a a newly generated "moon" for quick one-click access.
  - **Plug-ins & Universal MCP:** Toggle built-in tools (Google Search, App & Window Control, Clipboard, Read-Only Local Filesystem, GitHub, Figma, Higgsfield AI, Vercel, Linear) or connect any **Streamable HTTP / stdio MCP server**.
  - **Command Dashboard:** View live connection status & latency, read/copy the **Live Conversation Transcript**, configure voices, manage encrypted API keys, and customize hotkeys.
- **Smart Video & Speaker Audio Handling**
  - **System-Wide Echo Cancellation (Windows WASAPI Loopback + AEC):** Cancels audio from playing YouTube, Netflix, or Spotify videos in real time so Aegis hears *your voice* instead of your speakers. *(macOS uses built-in browser echo cancellation.)*
  - **Auto-Pause Video While Talking:** Automatically pauses your playing video when you speak and resumes playback ~1.8 seconds after Aegis finishes answering (toggleable in Settings).
- **Desktop & Media Control**
  - Open installed apps & folders (*"Open Chrome"*, *"Open Downloads"*, *"Open Recycle Bin"*), list/focus/minimize/maximize/snap/close windows, and control system volume & media playback.
- **Persistent Personal Memory**
  - Tell Aegis to remember preferences or facts across restarts (*"Remember I prefer short answers"*), list them, or forget them anytime.
- **Ghost Mode & System Tray**
  - Press **`Ctrl + Shift + G`** (Windows) or **`Cmd + Shift + G`** (macOS) to snap Aegis transparently to the edge of your screen in click-through **Ghost Mode** so it never gets in your way. Can change the hot key for Ghost Mode in the Aegis dashboard window.
- **Local OS-Encrypted API Keys**
  - Your API keys are never stored in plain text and never sent anywhere except directly to the official AI provider you choose—encrypted via **Windows Credential Manager** or **macOS Keychain**.

---

## Download & Installation

Download directly from the table above or visit the [**Releases**](https://github.com/matthewbaileyus/Aegis/releases) page.

### Windows (Windows 10 / 11 — 64-bit)
1. Download [**`Aegis_0.1.3_x64-setup.exe`**](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.3/Aegis_0.1.3_x64-setup.exe) *(recommended)* or [**`Aegis_0.1.3_x64_en-US.msi`**](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.3/Aegis_0.1.3_x64_en-US.msi).
2. Double-click the installer to run it.
   - *If Windows SmartScreen appears:* Click **More info → Run anyway** (standard for newly published unsigned open-source builds).
3. Follow the quick setup wizard.
4. Launch **Aegis** from your **Desktop** or **Start Menu**.
5. When prompted, allow **Microphone** access.

### macOS (macOS 11 Big Sur or newer)
1. Download the matching `.dmg`:
   - **Apple Silicon Macs (M1 / M2 / M3 / M4):** [**`Aegis_0.1.3_aarch64.dmg`**](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.3/Aegis_0.1.3_aarch64.dmg)
   - **Intel Macs:** [**`Aegis_0.1.3_x64.dmg`**](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.3/Aegis_0.1.3_x64.dmg)
   - *(Tip: Click the Apple menu `` → **About This Mac** to check whether you have Apple Silicon or Intel.)*
2. Double-click the downloaded `.dmg` file and drag **Aegis** into your **Applications** folder.
3. **First launch (unsigned build):**
   - Open **Applications**, **Right-Click (or Control-Click) Aegis**, and choose **Open → Open**.
   - *(On macOS Sequoia 15+, if blocked: open **System Settings → Privacy & Security**, scroll down to Security, and click **Open Anyway**.)*
4. **Grant Permissions when prompted** (or in **System Settings → Privacy & Security**):
   - **Microphone** — required for live voice conversations.
   - **Screen Recording** — required only if you turn on the green **Screen Vision** moon.
   - **Accessibility & Automation** — required only if you want Aegis to control windows or click/type on your desktop.

---

## API Key Setup (Free & Paid)

Aegis works with your own API keys—you only need **at least one** provider key to get started (and you can add all three to switch models anytime).

### 1. Google Gemini *(Best for getting started — Free Tier & Paid Tier)*
- **Free Tier:** Google AI Studio offers a free tier with rate limits—great for trying Aegis out at no cost.
- **Paid Tier:** For higher limits and uninterrupted Live Voice sessions, link a Google Cloud Billing account (**Pay-as-you-go**) in Google AI Studio.
- **How to get your key:**
  1. Go to [Google AI Studio](https://aistudio.google.com/apikey) and sign in with your Google account.
  2. Click **Create API key** and copy the key (`AIza...`).
  3. *(Optional for Paid Tier)* In AI Studio, click **Set up billing** to attach a billing account to that project.

### 2. OpenAI ChatGPT Realtime *(Paid API Credits)*
- OpenAI's Realtime Voice API (`gpt-realtime`) and Vision (`gpt-4o-mini`) require prepaid API credits (separate from a ChatGPT Plus subscription—even \$5 in credits lasts a long time for personal use).
- **How to get your key:**
  1. Go to [OpenAI Platform](https://platform.openai.com/api-keys) and sign in.
  2. Add a small credit balance under **Settings → Billing** (e.g. \$5–\$10).
  3. Go to **API Keys → Create new secret key** and copy the key (`sk-...`).

### 3. Anthropic Claude *(Paid API Credits)*
- Claude uses prepaid API credits from the Anthropic Console (separate from a Claude Pro subscription).
- **How to get your key:**
  1. Go to [Anthropic Console](https://console.anthropic.com/settings/keys) and sign in.
  2. Add API credits under **Plans & Billing**.
  3. Click **Create Key** and copy the key (`sk-ant-...`).
  4. *(Tip)* Claude can speak using **free offline Windows/macOS voices**, or use **OpenAI / Gemini HD voices** if you also enter one of those keys.

### Entering Your Keys in Aegis
1. Launch **Aegis** and click the **Dashboard** moon (the 4-square grid icon).
2. Open the **Settings** tab.
3. Paste one or more API keys into the **Gemini**, **Claude**, or **ChatGPT** fields.
4. Choose your preferred voice for each model and click **Save Settings**.
5. Your keys are immediately encrypted in **Windows Credential Manager** (or **macOS Keychain**).

---

## How to Use Aegis

| Action | How to Do It |
| --- | --- |
| **Move the Orb** | Click and drag the center of the 3D Dust Orb anywhere on screen |
| **Switch AI Model** | **Double-click** the center orb (Gemini ↔ Claude ↔ ChatGPT) |
| **Talk Hands-Free** | Just speak naturally — Aegis stays on \$0 standby until you talk |
| **Mute / Unmute Mic** | Click the **Mic** moon (turns red when muted) |
| **Let Aegis See & Control Your Screen** | Click the **Screen Vision** moon (monitor icon — pulses green when ON) |
| **Upload Files / Images** | Click the **`+`** moon to attach docs, code, or screenshots |
| **Manage Plug-ins & MCP** | Click the **Plug** moon to toggle tools or add custom MCP servers |
| **View Transcript & Settings** | Click the **Dashboard** moon (4-square grid icon) |
| **Ghost Mode (Click-Through)** | Press **`Ctrl + Shift + G`** (Windows) or **`Cmd + Shift + G`** (macOS) |
| **System Tray Menu** | Right-click the Aegis canister icon in your taskbar/tray to Show/Hide, toggle Ghost Mode, open Dashboard, or Quit |

### Example Things You Can Say
- *"Hey Aegis, what's on my screen right now?"* *(with green Screen Vision ON)*
- *"Open Chrome and search for weekend weather."*
- *"Snap VS Code to the left half of my screen."*
- *"Close the Aegis Dashboard."*
- *"Turn the volume down"* / *"Pause the music."*
- *"Remember that my GitHub username is..."*

---

## Building from Source (Developers)

### Prerequisites
- [Node.js 20+](https://nodejs.org/)
- [Rust toolchain](https://rustup.rs/)
- [Tauri v2 system prerequisites](https://v2.tauri.app/start/prerequisites/)

### Run & Build
```bash
npm install
npm run tauri dev     # Run in development mode
npm run tauri build   # Build native installer (.exe/.msi on Windows, .dmg on macOS)
```

---

## Privacy & Security

- **Bring Your Own Key:** Aegis connects directly from your machine to Google, OpenAI, or Anthropic—there is no middleman server.
- **OS Keychain Storage:** API keys are encrypted via Windows Credential Manager / macOS Keychain.
- **Screen Vision Starts OFF:** Screen capture and desktop control are disabled on every launch until you explicitly click the green Screen Vision moon.

---

## License

Released under the [MIT License](LICENSE).
