<div align="center">
  <img src="docs/aegis-brand.png" alt="Aegis Desktop AI Assistant" width="320" />

  <h1>AEGIS</h1>
  <p><strong>A floating 3D desktop AI companion with live voice, glowing glass HUD panels, screen vision, and 1-click switching between Gemini, Claude, and ChatGPT.</strong></p>

  <p>
    <a href="https://github.com/matthewbaileyus/Aegis/releases/latest"><img src="https://img.shields.io/github/v/release/matthewbaileyus/Aegis?style=flat-square&color=38bdf8&label=Release" alt="Latest Release" /></a>
    <a href="https://github.com/matthewbaileyus/Aegis/releases"><img src="https://img.shields.io/github/downloads/matthewbaileyus/Aegis/total?style=flat-square&color=a855f7&label=Downloads" alt="Total Downloads" /></a>
    <a href="https://github.com/matthewbaileyus/Aegis/releases/latest"><img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS-1e293b?style=flat-square" alt="Platforms" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="MIT License" /></a>
  </p>

  <p>
    <a href="https://matthewbaileyus.github.io/Aegis/"><strong>Website &amp; Live Demo</strong></a>
    &nbsp;•&nbsp;
    <a href="#download">Download</a>
    &nbsp;•&nbsp;
    <a href="#quick-start">Quick Start</a>
    &nbsp;•&nbsp;
    <a href="#controls">Controls</a>
  </p>
</div>

---

## See Aegis in Action

<p align="center">
  <img src="docs/screenshots/hud-overview.jpg" alt="Aegis Command HUD and Floating 3D Orb" width="100%" />
</p>

### 3 Switchable AI Models *(Double-click the Orb)*
| Google Gemini Live | Anthropic Claude | OpenAI ChatGPT Realtime |
| :---: | :---: | :---: |
| <img src="docs/screenshots/orb-gemini.jpg" alt="Gemini Orb" /> | <img src="docs/screenshots/orb-claude.jpg" alt="Claude Orb" /> | <img src="docs/screenshots/orb-chatgpt.jpg" alt="ChatGPT Orb" /> |

### Glowing Glass HUD Panels
| Command HUD Settings | Data Uplink (File Drop) | Live Transcript |
| :---: | :---: | :---: |
| <img src="docs/screenshots/hud-settings.jpg" alt="Settings HUD" /> | <img src="docs/screenshots/hud-upload.jpg" alt="Upload HUD" /> | <img src="docs/screenshots/hud-transcript.jpg" alt="Transcript HUD" /> |

---

## Download

| Platform | Recommended Installer | Alternative |
| --- | --- | --- |
| **Windows 10 / 11 (64-bit)** | [**`Aegis_0.1.5_x64-setup.exe`**](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.5/Aegis_0.1.5_x64-setup.exe) | [`Aegis_0.1.5_x64_en-US.msi`](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.5/Aegis_0.1.5_x64_en-US.msi) |
| **macOS Apple Silicon (M1–M4)** | [**`Aegis_0.1.5_aarch64.dmg`**](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.5/Aegis_0.1.5_aarch64.dmg) | — |
| **macOS Intel (x64)** | [**`Aegis_0.1.5_x64.dmg`**](https://github.com/matthewbaileyus/Aegis/releases/download/v0.1.5/Aegis_0.1.5_x64.dmg) | — |

> **First launch (unsigned open-source build):**  
> • **Windows:** If SmartScreen appears, click **More info → Run anyway**.  
> • **macOS:** Right-click Aegis in **Applications → Open → Open** (or allow in **System Settings → Privacy & Security**).

---

## Quick Start

1. **Install & Launch Aegis** and allow **Microphone** access.
2. **Add at least one API key** in **Dashboard (4-square moon) → Settings**:
   - **Google Gemini** *(Free tier available)* — [Get key at Google AI Studio](https://aistudio.google.com/apikey)
   - **OpenAI ChatGPT** *(Prepaid API credits)* — [Get key at OpenAI Platform](https://platform.openai.com/api-keys)
   - **Anthropic Claude** *(Prepaid API credits)* — [Get key at Anthropic Console](https://console.anthropic.com/settings/keys)
3. **Click Save Configuration and just start talking.** Aegis stays on \$0 standby until you speak.

---

## Highlights

- **Hands-Free Voice & Echo Cancellation:** Windows WASAPI loopback AEC ignores playing YouTube/Spotify audio and automatically pauses your video while you talk, then resumes after Aegis answers.
- **Opt-In Screen Vision & Desktop Control:** Click the green **Monitor** moon to let Aegis see your screen, open apps/folders, and organize windows. Starts **OFF** on every launch.
- **Universal MCP & Built-in Tools:** Toggle Google Search, App/Window Control, Clipboard, Local Filesystem, GitHub, Figma, Vercel, Linear, or connect any **HTTP / stdio MCP server**.
- **Private & Local (BYOK):** Connects directly to Google, OpenAI, or Anthropic—no middleman servers. Keys are encrypted in **Windows Credential Manager** or **macOS Keychain**.

---

## Controls

| Action | How |
| --- | --- |
| **Move the Orb** | Drag the center of the orb anywhere on screen |
| **Switch AI Model** | **Double-click** the center orb (Gemini ↔ Claude ↔ ChatGPT) |
| **Mute / Unmute** | Click the **Mic** moon (turns red when muted) |
| **Screen Vision + Control** | Click the **Monitor** moon (pulses green when active) |
| **Upload Files / Images** | Click the **`+`** moon |
| **Plug-ins & MCP** | Click the **Plug** moon |
| **Dashboard & Settings** | Click the **4-square** moon |
| **Ghost Mode (Click-Through)** | Press **`Ctrl + Shift + G`** (Win) / **`Cmd + Shift + G`** (Mac) — customizable in Settings |

---

## Build from Source

Requires [Node.js 20+](https://nodejs.org/), [Rust](https://rustup.rs/), and [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
npm install
npm run tauri dev     # Development mode
npm run tauri build   # Native installer (.exe/.msi or .dmg)
```

Released under the [MIT License](LICENSE).
