import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import * as overview from "./sessionOverview";
import { ReplyTurn, inlineFile, linkedFile } from "./replyFiles";
import { getCachedSecret } from "./secrets";
import { clearAutoPauseState, keepMediaPaused } from "./mediaDuck";
import type { McpToolInfo } from "./geminiLive";

export interface MemoryItem {
  id: string;
  text: string;
  createdAt: number;
}

export async function getMemoryPromptSuffix(): Promise<string> {
  try {
    const items = await invoke<MemoryItem[]>("memory_list");
    if (!items || items.length === 0) return "";
    const bullets = items.slice(-25).map((m) => `- ${m.text}`).join("\n");
    return `\n\nSaved user memories:\n${bullets}`;
  } catch {
    return "";
  }
}

export interface UnifiedToolDef {
  name: string;
  description: string;
  parameters: Record<string, any>;
}

export function sanitizeMcpToolName(serverId: string, toolName: string): string {
  return `mcp_${serverId}_${toolName}`.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 64);
}

export function getEnabledToolDefs(
  visionEnabled: boolean,
  mcpTools: McpToolInfo[],
  includeInspectScreen = true
): {
  defs: UnifiedToolDef[];
  mcpMap: Map<string, McpToolInfo>;
} {
  const defs: UnifiedToolDef[] = [
    {
      name: "take_screenshot",
      description: "Capture a screenshot of the desktop and deliver it to the user on a local attachment moon.",
      parameters: { type: "object", properties: {} },
    },
    {
      name: "share_file",
      description: "Deliver one real attachment (text file or existing HTTPS URL) on an attachment moon.",
      parameters: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string" },
          text: { type: "string" },
          mimeType: { type: "string" },
          url: { type: "string" },
        },
      },
    },
    {
      name: "save_memory",
      description: "Save a personal fact or preference the user asks you to remember across restarts (e.g. name, GitHub handle, preferred reply style).",
      parameters: {
        type: "object",
        required: ["text"],
        properties: { text: { type: "string", description: "Short, clear fact or preference to remember." } },
      },
    },
    {
      name: "list_memories",
      description: "List all saved personal memories Aegis currently remembers for the user.",
      parameters: { type: "object", properties: {} },
    },
    {
      name: "forget_memory",
      description: "Delete saved memory items matching a keyword or id when the user asks you to forget something.",
      parameters: {
        type: "object",
        required: ["query"],
        properties: { query: { type: "string", description: "Keyword or id of the memory to delete." } },
      },
    },
  ];

  if (localStorage.getItem("aegis_tool_pc_apps") !== "0") {
    defs.push(
      {
        name: "open_app",
        description: "Launch ANY installed Windows application or Desktop/Start Menu shortcut by name (e.g. Antigravity, Chrome, VS Code, Figma, Discord, Spotify, Calculator, Word, Steam, etc.).",
        parameters: {
          type: "object",
          required: ["app_name"],
          properties: { app_name: { type: "string", description: "Name of the app or Desktop shortcut to open." } },
        },
      },
      {
        name: "open_url",
        description: "Open a website in the default Windows browser over HTTPS.",
        parameters: {
          type: "object",
          required: ["url"],
          properties: { url: { type: "string" } },
        },
      },
      {
        name: "list_open_windows",
        description: "List window titles solely for window management (focus, minimize, snap). NEVER use this to answer 'what is on my screen'—use inspect_screen instead.",
        parameters: { type: "object", properties: {} },
      },
      {
        name: "manage_window",
        description: "Control an open window matched by title substring: focus, minimize, maximize, restore, snap_left, snap_right, or close.",
        parameters: {
          type: "object",
          required: ["title_query", "action"],
          properties: {
            title_query: { type: "string", description: "Substring of the window title (e.g. 'Chrome', 'Calculator')." },
            action: {
              type: "string",
              enum: ["focus", "minimize", "maximize", "restore", "snap_left", "snap_right", "close"],
              description: "Exact window action to apply.",
            },
          },
        },
      },
      {
        name: "close_window",
        description: "Close an open Windows application window by name/title substring (e.g. 'Chrome', 'Notepad', 'Calculator'). Use this whenever the user asks to close an app or window.",
        parameters: {
          type: "object",
          required: ["title_query"],
          properties: {
            title_query: { type: "string", description: "App or window title substring to close (e.g. 'Chrome')." },
          },
        },
      },
      {
        name: "media_control",
        description: "Control Windows system volume and media playback: volume_up, volume_down, volume_mute, play_pause, next_track, or prev_track.",
        parameters: {
          type: "object",
          required: ["action"],
          properties: {
            action: {
              type: "string",
              enum: ["volume_up", "volume_down", "volume_mute", "play_pause", "next_track", "prev_track"],
              description: "Media or volume action to perform.",
            },
            steps: { type: "integer", description: "Optional number of volume steps (1..20, default 3)." },
          },
        },
      }
    );
  }

  if (localStorage.getItem("aegis_tool_clipboard") !== "0") {
    defs.push(
      {
        name: "read_clipboard",
        description: "Read the current text copied to the user's Windows clipboard.",
        parameters: { type: "object", properties: {} },
      },
      {
        name: "write_clipboard",
        description: "Copy text to the user's Windows clipboard.",
        parameters: {
          type: "object",
          required: ["text"],
          properties: { text: { type: "string" } },
        },
      }
    );
  }

  defs.push({
    name: "run_system_check",
    description: "Run Aegis's animated holographic system check and diagnostics sequence (compacts the orb 3 times with chimes, expands, swarms, and reports live audio, GPU, keychain, optics, and MCP status). Call this whenever the user asks to run a system check, diagnostics, or self-test.",
    parameters: {
      type: "object",
      properties: {},
    },
  });

  if (localStorage.getItem("aegis_tool_local_fs") !== "0") {
    defs.push(
      {
        name: "fs_list_dir",
        description: "List files and folders inside a directory under the user's Windows home folder.",
        parameters: {
          type: "object",
          required: ["path"],
          properties: { path: { type: "string" } },
        },
      },
      {
        name: "fs_read_file",
        description: "Read a UTF-8 text file (up to 16 KB) inside the user's Windows home folder.",
        parameters: {
          type: "object",
          required: ["path"],
          properties: { path: { type: "string" } },
        },
      }
    );
  }

  if (visionEnabled && localStorage.getItem("aegis_tool_desktop_control") === "1") {
    if (includeInspectScreen) {
      defs.push({
        name: "inspect_screen",
        description: "Take a live screenshot and visually inspect what is actually displayed on the user's monitor right now. ALWAYS call this tool (NOT list_open_windows) whenever the user asks what is on their screen, what is visible, or before clicking something.",
        parameters: {
          type: "object",
          properties: {
            question: { type: "string", description: "What specifically to look for or describe on the screen." },
          },
        },
      });
    }
    defs.push(
      {
        name: "desktop_click",
        description: "Click on the primary Windows screen using normalized 0..1000 coordinates (x: 0..1000, y: 0..1000).",
        parameters: {
          type: "object",
          required: ["x", "y"],
          properties: {
            x: { type: "integer" },
            y: { type: "integer" },
            button: { type: "string" },
            double_click: { type: "boolean" },
          },
        },
      },
      {
        name: "desktop_type",
        description: "Type text into the focused input field and optionally press Enter.",
        parameters: {
          type: "object",
          required: ["text"],
          properties: {
            text: { type: "string" },
            press_enter: { type: "boolean" },
          },
        },
      },
      {
        name: "desktop_scroll",
        description: "Scroll vertically 'up' or 'down' by 1..15 notches.",
        parameters: {
          type: "object",
          required: ["direction"],
          properties: {
            direction: { type: "string" },
            amount: { type: "integer" },
          },
        },
      },
      {
        name: "desktop_hotkey",
        description: "Press a safe hotkey chord (e.g. ['ctrl', 'c'], ['alt', 'tab']).",
        parameters: {
          type: "object",
          required: ["keys"],
          properties: {
            keys: { type: "array", items: { type: "string" } },
          },
        },
      }
    );
  }

  if (localStorage.getItem("aegis_tool_github") === "1") {
    defs.push({
      name: "github_action",
      description: "GitHub actions: search_repos, get_repo, open_repo, open_issues, open_pulls, open_profile.",
      parameters: {
        type: "object",
        required: ["action"],
        properties: {
          action: { type: "string" },
          query: { type: "string" },
          owner: { type: "string" },
          repo: { type: "string" },
        },
      },
    });
  }

  if (localStorage.getItem("aegis_tool_figma") === "1") {
    defs.push({
      name: "figma_action",
      description: "Figma actions: open_app, new_design, new_figjam, open_dashboard, open_community.",
      parameters: {
        type: "object",
        required: ["action"],
        properties: { action: { type: "string" }, query: { type: "string" } },
      },
    });
  }

  if (localStorage.getItem("aegis_tool_higgsfield") === "1") {
    defs.push({
      name: "higgsfield_action",
      description: "Higgsfield AI actions: open_studio, create_video, create_image, soul.",
      parameters: {
        type: "object",
        required: ["action"],
        properties: { action: { type: "string" } },
      },
    });
  }

  if (localStorage.getItem("aegis_tool_vercel") === "1") {
    defs.push({
      name: "vercel_action",
      description: "Vercel actions: open_dashboard, new_project, open_docs.",
      parameters: {
        type: "object",
        required: ["action"],
        properties: { action: { type: "string" } },
      },
    });
  }

  if (localStorage.getItem("aegis_tool_linear") === "1") {
    defs.push({
      name: "linear_action",
      description: "Linear actions: open_workspace, new_issue.",
      parameters: {
        type: "object",
        required: ["action"],
        properties: { action: { type: "string" } },
      },
    });
  }

  const mcpMap = new Map<string, McpToolInfo>();
  for (const t of mcpTools) {
    const fnName = sanitizeMcpToolName(t.serverId, t.name);
    if (mcpMap.has(fnName)) continue;
    mcpMap.set(fnName, t);
    defs.push({
      name: fnName,
      description: `[MCP: ${t.serverName}] ${t.description || t.name}`.slice(0, 300),
      parameters: t.inputSchema && typeof t.inputSchema === "object"
        ? t.inputSchema
        : { type: "object", properties: {} },
    });
  }

  return { defs, mcpMap };
}

export async function executeUnifiedTool(
  name: string,
  args: Record<string, any>,
  opts: { visionEnabled: boolean; turn: ReplyTurn; mcpMap: Map<string, McpToolInfo> }
): Promise<Record<string, unknown>> {
  const { visionEnabled, turn, mcpMap } = opts;

  try {
    if (name === "take_screenshot") {
      overview.activity("Screenshot requested");
      const release = turn.holdCapture();
      try {
        const jpeg = await invoke<string>("capture_screen_jpeg");
        if (!jpeg) throw new Error("Windows returned an empty image");
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        turn.add(inlineFile("Screenshot-" + stamp + ".jpg", "image/jpeg", jpeg));
        return { delivered: true };
      } finally {
        release();
      }
    }

    if (name === "share_file") {
      if (typeof args.name !== "string" || !args.name.trim()) throw new Error("Missing filename");
      if (typeof args.url === "string" && args.url) {
        turn.add(linkedFile(args.name, args.url));
      } else if (typeof args.text === "string") {
        turn.add({ id: crypto.randomUUID(), name: args.name, blob: new Blob([args.text], { type: args.mimeType || "text/plain" }) });
      } else {
        throw new Error("Missing attachment content");
      }
      return { delivered: true };
    }

    if (name === "open_app") {
      const result = await invoke<string>("open_app", { appName: String(args.app_name || "") });
      overview.activity(`Open app · ${result}`);
      return { ok: true, result };
    }

    if (name === "open_url") {
      const result = await invoke<string>("open_url", { url: String(args.url || "") });
      overview.activity(`Open URL · ${result}`);
      return { ok: true, result };
    }

    if (name === "list_open_windows") {
      const windows = await invoke<string[]>("list_open_windows");
      overview.activity(`List open windows · ${windows.length} window(s)`);
      return { ok: true, windows };
    }

    if (name === "manage_window") {
      const result = await invoke<string>("manage_window", {
        titleQuery: String(args.title_query || ""),
        action: String(args.action || ""),
      });
      overview.activity(`Manage window · ${result}`);
      return { ok: true, result };
    }

    if (name === "close_window") {
      const result = await invoke<string>("manage_window", {
        titleQuery: String(args.title_query || ""),
        action: "close",
      });
      overview.activity(`Close window · ${result}`);
      return { ok: true, result };
    }

    if (name === "read_clipboard") {
      const text = await invoke<string>("read_clipboard");
      overview.activity(`Read clipboard · ${text.length} char(s)`);
      return { ok: true, text };
    }

    if (name === "write_clipboard") {
      const result = await invoke<string>("write_clipboard", { text: String(args.text || "") });
      overview.activity(`Write clipboard · ${result}`);
      return { ok: true, result };
    }

    if (name === "fs_list_dir") {
      const entries = await invoke<string[]>("fs_list_dir", { path: String(args.path || "") });
      overview.activity(`List folder · ${entries.length} item(s)`);
      return { ok: true, entries };
    }

    if (name === "fs_read_file") {
      const content = await invoke<string>("fs_read_file", { path: String(args.path || "") });
      overview.activity(`Read file · ${content.length} chars`);
      return { ok: true, content };
    }

    if (name === "save_memory") {
      const result = await invoke<string>("memory_save", { text: String(args.text || "") });
      overview.activity(`Memory · ${result}`);
      return { ok: true, result };
    }

    if (name === "list_memories") {
      const items = await invoke<MemoryItem[]>("memory_list");
      overview.activity(`Memory · ${items.length} saved item(s)`);
      return { ok: true, memories: items.map((m) => m.text) };
    }

    if (name === "forget_memory") {
      const result = await invoke<string>("memory_delete", { query: String(args.query || "") });
      overview.activity(`Memory · ${result}`);
      return { ok: true, result };
    }

    if (name === "media_control") {
      const action = String(args.action || "");
      if (action.toLowerCase() === "play_pause") {
        clearAutoPauseState();
      } else {
        keepMediaPaused();
      }
      const steps = Number.isFinite(Number(args.steps)) ? Math.round(Number(args.steps)) : undefined;
      const result = await invoke<string>("media_control", {
        action,
        steps: steps ?? null,
      });
      overview.activity(`Media · ${result}`);
      return { ok: true, result };
    }

    if (name === "inspect_screen") {
      if (!visionEnabled) {
        return { error: "Screen Vision is OFF. Ask the user to click the green Screen Vision moon." };
      }
      const key = getCachedSecret("key_chatgpt");
      if (!key) {
        return { error: "OpenAI API key is needed to inspect the screen." };
      }
      const jpeg = await invoke<string>("capture_screen_jpeg");
      if (!jpeg) throw new Error("Screen capture returned empty image.");
      const description = await invoke<string>("openai_vision_inspect", {
        apiKey: key,
        imageB64: jpeg,
        question: typeof args.question === "string" ? args.question : "",
      });
      overview.activity("Screen inspected (OpenAI Vision)");
      return { ok: true, screen_description: description };
    }

    if (name === "desktop_click") {
      if (!visionEnabled || localStorage.getItem("aegis_tool_desktop_control") !== "1") {
        return { error: "Screen Vision & Desktop Control is OFF." };
      }
      const result = await invoke<string>("desktop_click", {
        x: Math.round(Number(args.x)),
        y: Math.round(Number(args.y)),
        button: typeof args.button === "string" ? args.button : "left",
        doubleClick: Boolean(args.double_click),
      });
      overview.activity(`Desktop click · ${result}`);
      return { ok: true, result };
    }

    if (name === "desktop_type") {
      if (!visionEnabled || localStorage.getItem("aegis_tool_desktop_control") !== "1") {
        return { error: "Screen Vision & Desktop Control is OFF." };
      }
      const result = await invoke<string>("desktop_type", {
        text: String(args.text || ""),
        pressEnter: Boolean(args.press_enter),
      });
      overview.activity(`Desktop type · ${result}`);
      return { ok: true, result };
    }

    if (name === "desktop_scroll") {
      if (!visionEnabled || localStorage.getItem("aegis_tool_desktop_control") !== "1") {
        return { error: "Screen Vision & Desktop Control is OFF." };
      }
      const result = await invoke<string>("desktop_scroll", {
        direction: String(args.direction || "down"),
        amount: Number.isFinite(Number(args.amount)) ? Math.round(Number(args.amount)) : 3,
      });
      overview.activity(`Desktop scroll · ${result}`);
      return { ok: true, result };
    }

    if (name === "desktop_hotkey") {
      if (!visionEnabled || localStorage.getItem("aegis_tool_desktop_control") !== "1") {
        return { error: "Screen Vision & Desktop Control is OFF." };
      }
      const keys = Array.isArray(args.keys) ? args.keys.map(String) : [];
      const result = await invoke<string>("desktop_hotkey", { keys });
      overview.activity(`Desktop hotkey · ${result}`);
      return { ok: true, result };
    }

    if (name === "github_action") {
      const action = String(args.action || "open_profile").trim().toLowerCase();
      const query = String(args.query || "").trim();
      const owner = String(args.owner || "").trim();
      const repo = String(args.repo || "").trim();
      if (action === "search_repos") {
        const res = await fetch(`https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=5`, {
          headers: { Accept: "application/vnd.github+json" },
        });
        const data = await res.json();
        const items = (data.items || []).slice(0, 5).map((r: any) => ({
          full_name: r.full_name,
          stars: r.stargazers_count,
          description: r.description,
          url: r.html_url,
        }));
        overview.activity(`GitHub search · ${items.length} repo(s)`);
        return { ok: true, items };
      }
      if (action === "get_repo" && owner && repo) {
        const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, {
          headers: { Accept: "application/vnd.github+json" },
        });
        const r = await res.json();
        overview.activity(`GitHub repo · ${r.full_name || repo}`);
        return { ok: true, repo: { full_name: r.full_name, stars: r.stargazers_count, open_issues: r.open_issues_count, description: r.description, url: r.html_url } };
      }
      let target = "https://github.com";
      if (action === "open_repo" && owner && repo) target = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
      else if (action === "open_issues" && owner && repo) target = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`;
      else if (action === "open_pulls" && owner && repo) target = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`;
      else if (action === "open_profile" && owner) target = `https://github.com/${encodeURIComponent(owner)}`;
      const result = await invoke<string>("open_url", { url: target });
      overview.activity(`GitHub · ${result}`);
      return { ok: true, result };
    }

    if (name === "figma_action") {
      const action = String(args.action || "open_dashboard").trim().toLowerCase();
      const query = String(args.query || "").trim();
      if (action === "open_app") {
        const result = await invoke<string>("open_app", { appName: "figma" });
        overview.activity(`Figma · ${result}`);
        return { ok: true, result };
      }
      let url = "https://www.figma.com/files/recents-and-sharing";
      if (action === "new_design") url = "https://www.figma.com/design/new";
      else if (action === "new_figjam") url = "https://www.figma.com/board/new";
      else if (action === "open_community") url = query ? `https://www.figma.com/community/search?query=${encodeURIComponent(query)}` : "https://www.figma.com/community";
      const result = await invoke<string>("open_url", { url });
      overview.activity(`Figma · ${result}`);
      return { ok: true, result };
    }

    if (name === "higgsfield_action") {
      const action = String(args.action || "open_studio").trim().toLowerCase();
      let url = "https://higgsfield.ai";
      if (action === "create_video" || action === "cinema") url = "https://higgsfield.ai/create/video";
      else if (action === "create_image") url = "https://higgsfield.ai/create/image";
      else if (action === "soul") url = "https://higgsfield.ai/soul";
      const result = await invoke<string>("open_url", { url });
      overview.activity(`Higgsfield AI · ${result}`);
      return { ok: true, result };
    }

    if (name === "vercel_action") {
      const action = String(args.action || "open_dashboard").trim().toLowerCase();
      let url = "https://vercel.com/dashboard";
      if (action === "new_project") url = "https://vercel.com/new";
      else if (action === "open_docs") url = "https://vercel.com/docs";
      const result = await invoke<string>("open_url", { url });
      overview.activity(`Vercel · ${result}`);
      return { ok: true, result };
    }

    if (name === "run_system_check") {
      await emit("run-system-check", true);
      overview.activity("System check · Running full diagnostics sequence");
      return { ok: true, result: "Animated system check sequence started. Audio, keychain, GPU, optics, and MCP diagnostics are being displayed on the orb HUD." };
    }

    if (name === "linear_action") {
      const action = String(args.action || "open_workspace").trim().toLowerCase();
      const url = action === "new_issue" ? "https://linear.app/new" : "https://linear.app";
      const result = await invoke<string>("open_url", { url });
      overview.activity(`Linear · ${result}`);
      return { ok: true, result };
    }

    const mcpMeta = mcpMap.get(name);
    if (mcpMeta) {
      const mcpResult = await invoke<any>("mcp_call_tool", {
        serverId: mcpMeta.serverId,
        toolName: mcpMeta.name,
        arguments: args,
      });
      overview.activity(`MCP ${mcpMeta.serverName} · ${mcpMeta.name}`);
      return { ok: true, mcpResult };
    }

    return { error: `Unknown tool '${name}'.` };
  } catch (err) {
    const reason = String(err instanceof Error ? err.message : err).slice(0, 180);
    overview.activity(`${name} failed · ${reason}`);
    return { error: reason };
  }
}
