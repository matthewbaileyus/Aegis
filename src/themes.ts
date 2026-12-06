export interface ThemeDef {
  id: "gemini" | "claude" | "chatgpt";
  name: string;
  subtitle: string;
  colors: string[];
  accent: string;
  rgb: string;
}

export const THEMES: ThemeDef[] = [
  { id: "gemini", name: "Google Gemini", subtitle: "Gemini Live Voice + Chat", colors: ["#38bdf8", "#818cf8", "#c084fc", "#e0f2fe"], accent: "#38bdf8", rgb: "56, 189, 248" },
  { id: "claude", name: "Anthropic Claude", subtitle: "Claude Chat + Code", colors: ["#d97757", "#f59e0b", "#fbbf24", "#fef3c7"], accent: "#f59e0b", rgb: "245, 158, 11" },
  { id: "chatgpt", name: "OpenAI ChatGPT", subtitle: "Realtime Voice + Chat", colors: ["#10a37f", "#14b8a6", "#34d399", "#d1fae5"], accent: "#10b981", rgb: "16, 185, 129" },
];

export function migrateAegisStorage() {
  if (localStorage.getItem("aegis_migrated_v1") === "1") return;
  const pairs: [string, string][] = [
    ["aetheris_theme", "aegis_theme"],
    ["aetheris_voice", "aegis_voice"],
    ["aetheris_voice_chatgpt", "aegis_voice_chatgpt"],
    ["aetheris_voice_claude", "aegis_voice_claude"],
    ["aetheris_hotkey", "aegis_hotkey"],
    ["aetheris_tool_g_search", "aegis_tool_g_search"],
    ["aetheris_tool_pc_apps", "aegis_tool_pc_apps"],
    ["aetheris_tool_github", "aegis_tool_github"],
    ["aetheris_tool_figma", "aegis_tool_figma"],
    ["aetheris_tool_higgsfield", "aegis_tool_higgsfield"],
    ["aetheris_tool_local_fs", "aegis_tool_local_fs"],
    ["aetheris_tool_vercel", "aegis_tool_vercel"],
    ["aetheris_tool_linear", "aegis_tool_linear"],
  ];
  for (const [oldKey, newKey] of pairs) {
    const val = localStorage.getItem(oldKey);
    if (val !== null && localStorage.getItem(newKey) === null) {
      localStorage.setItem(newKey, val);
    }
  }
  localStorage.setItem("aegis_migrated_v1", "1");
}
