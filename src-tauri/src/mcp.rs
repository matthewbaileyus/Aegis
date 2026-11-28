use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerConfig {
    pub id: String,
    pub name: String,
    pub transport: String, // "http" or "stdio"
    pub url: Option<String>,
    pub token: Option<String>,
    pub command: Option<String>,
    pub args: Option<Vec<String>>,
    pub env: Option<HashMap<String, String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolInfo {
    pub server_id: String,
    pub server_name: String,
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}

enum TransportConn {
    Http {
        client: Client,
        url: String,
        token: Option<String>,
        session_id: Option<String>,
    },
    Stdio {
        child: Child,
        stdin: ChildStdin,
        stdout: BufReader<ChildStdout>,
    },
}

struct ConnectedServer {
    config: McpServerConfig,
    conn: TransportConn,
    next_id: u64,
    tools: Vec<McpToolInfo>,
}

impl Drop for ConnectedServer {
    fn drop(&mut self) {
        if let TransportConn::Stdio { child, .. } = &mut self.conn {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl ConnectedServer {
    fn send_notification(&mut self, method: &str, params: Value) -> Result<(), String> {
        let payload = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params
        });
        match &mut self.conn {
            TransportConn::Http {
                client,
                url,
                token,
                session_id,
            } => {
                let mut req = client
                    .post(url.as_str())
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json, text/event-stream");
                if let Some(tok) = token {
                    if !tok.trim().is_empty() {
                        req = req.header("Authorization", format!("Bearer {}", tok.trim()));
                    }
                }
                if let Some(sid) = session_id {
                    req = req.header("Mcp-Session-Id", sid.as_str());
                }
                let _ = req.json(&payload).send();
                Ok(())
            }
            TransportConn::Stdio { stdin, .. } => {
                let line = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
                writeln!(stdin, "{}", line).map_err(|e| format!("MCP stdio write failed: {}", e))?;
                stdin
                    .flush()
                    .map_err(|e| format!("MCP stdio flush failed: {}", e))?;
                Ok(())
            }
        }
    }

    fn send_request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next_id;
        self.next_id += 1;
        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params
        });

        match &mut self.conn {
            TransportConn::Http {
                client,
                url,
                token,
                session_id,
            } => {
                let mut req = client
                    .post(url.as_str())
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json, text/event-stream");
                if let Some(tok) = token {
                    if !tok.trim().is_empty() {
                        req = req.header("Authorization", format!("Bearer {}", tok.trim()));
                    }
                }
                if let Some(sid) = session_id {
                    req = req.header("Mcp-Session-Id", sid.as_str());
                }
                let resp = req
                    .json(&payload)
                    .send()
                    .map_err(|e| format!("MCP HTTP request failed: {}", e))?;

                if let Some(sid) = resp
                    .headers()
                    .get("mcp-session-id")
                    .and_then(|v| v.to_str().ok())
                {
                    *session_id = Some(sid.to_string());
                }

                let status = resp.status();
                let content_type = resp
                    .headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_lowercase();
                let body = resp
                    .text()
                    .map_err(|e| format!("Failed reading MCP HTTP response: {}", e))?;

                if !status.is_success() {
                    return Err(format!(
                        "MCP server returned HTTP {}: {}",
                        status.as_u16(),
                        body.chars().take(240).collect::<String>()
                    ));
                }

                let parsed = if content_type.contains("text/event-stream") || body.trim_start().starts_with("event:") || body.trim_start().starts_with("data:") {
                    parse_sse_jsonrpc(&body, id)?
                } else {
                    serde_json::from_str::<Value>(&body)
                        .map_err(|e| format!("Invalid MCP JSON response: {}", e))?
                };

                extract_rpc_result(parsed)
            }
            TransportConn::Stdio { stdin, stdout, .. } => {
                let line = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
                writeln!(stdin, "{}", line).map_err(|e| format!("MCP stdio write failed: {}", e))?;
                stdin
                    .flush()
                    .map_err(|e| format!("MCP stdio flush failed: {}", e))?;

                let mut buf = String::new();
                for _ in 0..200 {
                    buf.clear();
                    let read = stdout
                        .read_line(&mut buf)
                        .map_err(|e| format!("MCP stdio read failed: {}", e))?;
                    if read == 0 {
                        return Err("MCP server closed stdout unexpectedly.".to_string());
                    }
                    let trimmed = buf.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                        continue;
                    };
                    if val.get("id").and_then(|v| v.as_u64()) == Some(id) {
                        return extract_rpc_result(val);
                    }
                }
                Err("Timed out waiting for MCP stdio response.".to_string())
            }
        }
    }
}

fn parse_sse_jsonrpc(body: &str, expected_id: u64) -> Result<Value, String> {
    let mut last_json: Option<Value> = None;
    for line in body.lines() {
        let trimmed = line.trim();
        if let Some(data) = trimmed.strip_prefix("data:") {
            let payload = data.trim();
            if payload.is_empty() || payload == "[DONE]" {
                continue;
            }
            if let Ok(val) = serde_json::from_str::<Value>(payload) {
                if val.get("id").and_then(|v| v.as_u64()) == Some(expected_id) {
                    return Ok(val);
                }
                last_json = Some(val);
            }
        }
    }
    last_json.ok_or_else(|| "MCP SSE stream contained no JSON-RPC payload.".to_string())
}

fn extract_rpc_result(val: Value) -> Result<Value, String> {
    if let Some(err) = val.get("error") {
        let msg = err
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("Unknown MCP error");
        return Err(msg.to_string());
    }
    Ok(val.get("result").cloned().unwrap_or(Value::Null))
}

fn validate_mcp_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let parsed = tauri::Url::parse(trimmed).map_err(|_| format!("Invalid MCP URL '{}'.", trimmed))?;
    let host = parsed.host_str().unwrap_or("");
    let is_local = host == "localhost" || host == "127.0.0.1";
    if parsed.scheme() != "https" && !(parsed.scheme() == "http" && is_local) {
        return Err("MCP HTTP URL must use https:// (or http://localhost).".to_string());
    }
    Ok(parsed.to_string())
}

#[derive(Default)]
struct McpManager {
    servers: HashMap<String, ConnectedServer>,
}

static MANAGER: OnceLock<Mutex<McpManager>> = OnceLock::new();

fn manager() -> &'static Mutex<McpManager> {
    MANAGER.get_or_init(|| Mutex::new(McpManager::default()))
}

pub fn connect_server(config: McpServerConfig) -> Result<Vec<McpToolInfo>, String> {
    if config.id.trim().is_empty() {
        return Err("MCP server id is required.".to_string());
    }

    let transport = config.transport.trim().to_lowercase();
    let conn = if transport == "http" {
        let url_raw = config
            .url
            .as_deref()
            .ok_or("MCP HTTP transport requires a URL.")?;
        let url = validate_mcp_url(url_raw)?;
        let client = Client::builder()
            .timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| format!("Failed to create HTTP client: {}", e))?;
        TransportConn::Http {
            client,
            url,
            token: config.token.clone(),
            session_id: None,
        }
    } else if transport == "stdio" {
        let cmd_name = config
            .command
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or("MCP stdio transport requires a command (e.g. 'npx').")?;
        let args = config.args.clone().unwrap_or_default();

        #[cfg(windows)]
        let mut cmd = {
            let lower = cmd_name.to_lowercase();
            if lower == "npx" || lower == "npm" || lower == "pnpm" || lower == "uvx" {
                let mut c = Command::new("cmd");
                c.arg("/C").arg(cmd_name).args(&args);
                c
            } else {
                let mut c = Command::new(cmd_name);
                c.args(&args);
                c
            }
        };
        #[cfg(not(windows))]
        let mut cmd = {
            let mut c = Command::new(cmd_name);
            c.args(&args);
            c
        };

        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        if let Some(envs) = &config.env {
            for (k, v) in envs {
                if !k.trim().is_empty() {
                    cmd.env(k.trim(), v);
                }
            }
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn MCP server '{}': {}", cmd_name, e))?;
        let stdin = child.stdin.take().ok_or("Failed to open MCP stdin.")?;
        let stdout = child.stdout.take().ok_or("Failed to open MCP stdout.")?;
        TransportConn::Stdio {
            child,
            stdin,
            stdout: BufReader::new(stdout),
        }
    } else {
        return Err(format!("Unsupported MCP transport '{}'. Use 'http' or 'stdio'.", transport));
    };

    let mut server = ConnectedServer {
        config: config.clone(),
        conn,
        next_id: 1,
        tools: Vec::new(),
    };

    let _init = server.send_request(
        "initialize",
        json!({
            "protocolVersion": "2025-03-26",
            "capabilities": {},
            "clientInfo": {
                "name": "Aegis",
                "version": "0.1.0"
            }
        }),
    )?;

    let _ = server.send_notification("notifications/initialized", json!({}));

    let tools_val = server.send_request("tools/list", json!({}))?;
    let raw_tools = tools_val
        .get("tools")
        .and_then(|t| t.as_array())
        .cloned()
        .unwrap_or_default();

    let mut discovered = Vec::new();
    for item in raw_tools {
        let Some(name) = item.get("name").and_then(|n| n.as_str()) else {
            continue;
        };
        let description = item
            .get("description")
            .and_then(|d| d.as_str())
            .unwrap_or("")
            .to_string();
        let input_schema = item
            .get("inputSchema")
            .cloned()
            .unwrap_or_else(|| json!({ "type": "object", "properties": {} }));
        discovered.push(McpToolInfo {
            server_id: config.id.clone(),
            server_name: config.name.clone(),
            name: name.to_string(),
            description,
            input_schema,
        });
    }

    server.tools = discovered.clone();

    let mut guard = manager().lock().map_err(|_| "MCP manager lock poisoned.")?;
    guard.servers.insert(config.id.clone(), server);
    Ok(discovered)
}

pub fn disconnect_server(server_id: &str) -> Result<String, String> {
    let mut guard = manager().lock().map_err(|_| "MCP manager lock poisoned.")?;
    if let Some(removed) = guard.servers.remove(server_id) {
        Ok(format!("Disconnected MCP server '{}'", removed.config.name))
    } else {
        Ok(format!("MCP server '{}' was not connected", server_id))
    }
}

pub fn list_all_tools() -> Vec<McpToolInfo> {
    let Ok(guard) = manager().lock() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for srv in guard.servers.values() {
        out.extend(srv.tools.iter().cloned());
    }
    out
}

pub fn call_tool(server_id: &str, tool_name: &str, arguments: Value) -> Result<Value, String> {
    let mut guard = manager().lock().map_err(|_| "MCP manager lock poisoned.")?;
    let server = guard
        .servers
        .get_mut(server_id)
        .ok_or_else(|| format!("MCP server '{}' is not connected.", server_id))?;

    server.send_request(
        "tools/call",
        json!({
            "name": tool_name,
            "arguments": if arguments.is_object() { arguments } else { json!({}) }
        }),
    )
}
