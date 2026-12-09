//! Messaging, phase M1: the agent send gate (Settings > Labs).
//!
//! An agent may hold Slack or Discord tools from an MCP server the user installed. Every
//! tool that sends, posts, schedules, replies, reacts, uploads, edits or deletes as the user
//! goes through a per-launch `PreToolUse` hook, and Patchroom shows an approval card. Read
//! tools pass. This module is pure: the default tool list, the glob matcher, the hook
//! matcher regex, the card's description of a call, the allowlist, and a read-only scan of
//! the MCP servers Claude Code would load.
//!
//! Nothing here stores message content. Prefs keep only what the user typed into Settings
//! (tool patterns, allowlist rules, "don't ask" destinations).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::prefs::PrefsError;

/// Send-type tools of known Slack and Discord MCP servers, as Claude Code names them
/// (`mcp__<server>__<tool>`, or `mcp__plugin_<plugin>_<server>__<tool>` for a plugin). The
/// server part is a wildcard, because the user picks the server key. `*` matches any run of
/// characters.
///
/// Sources (read 2026-12-08): the Slack MCP server docs (docs.slack.dev) and the `slack` plugin's
/// skills, the
/// archived Anthropic reference Slack server, `korotovsky/slack-mcp-server`,
/// `v-3/discordmcp`, `SaseQ/discord-mcp` and `barryyip0625/mcp-discord`.
pub const DEFAULT_SEND_TOOLS: &[&str] = &[
    // Slack, official MCP server: the `slack` plugin (`mcp__plugin_slack_slack__`), a user
    // server key, or the claude.ai connector. Its tools carry a `slack_` prefix of their own.
    "mcp__*__slack_send_message",
    "mcp__*__slack_send_message_draft",
    "mcp__*__slack_schedule_message",
    "mcp__*__slack_create_canvas",
    "mcp__*__slack_update_canvas",
    "mcp__*__slack_add_reaction",
    "mcp__*__slack_complete_file_upload",
    // Slack, archived reference server.
    "mcp__*__slack_post_message",
    "mcp__*__slack_reply_to_thread",
    // Slack, korotovsky/slack-mcp-server.
    "mcp__*lack*__conversations_add_message",
    "mcp__*lack*__reactions_add",
    "mcp__*lack*__reactions_remove",
    // Discord, v-3/discordmcp.
    "mcp__*iscord*__send-message",
    // Discord, SaseQ/discord-mcp.
    "mcp__*iscord*__send_message",
    "mcp__*iscord*__edit_message",
    "mcp__*iscord*__delete_message",
    "mcp__*iscord*__send_private_message",
    "mcp__*iscord*__edit_private_message",
    "mcp__*iscord*__delete_private_message",
    "mcp__*iscord*__add_reaction",
    "mcp__*iscord*__remove_reaction",
    "mcp__*iscord*__send_webhook_message",
    "mcp__*iscord*__create_forum_post",
    "mcp__*iscord*__modify_forum_post",
    // Discord, barryyip0625/mcp-discord.
    "mcp__*__discord_send",
    "mcp__*__discord_send_dm",
    "mcp__*__discord_reply_to_forum",
    "mcp__*__discord_create_forum_post",
    "mcp__*__discord_update_forum_post",
    "mcp__*__discord_delete_forum_post",
    "mcp__*__discord_forward_message",
    "mcp__*__discord_send_webhook_message",
    "mcp__*__discord_add_reaction",
    "mcp__*__discord_add_multiple_reactions",
    "mcp__*__discord_remove_reaction",
    "mcp__*__discord_edit_message",
    "mcp__*__discord_delete_message",
    "mcp__*__discord_pin_message",
    "mcp__*__discord_unpin_message",
];

/// Most user tool patterns kept.
pub const MAX_PATTERNS: usize = 64;
/// Longest user tool pattern.
pub const MAX_PATTERN_LEN: usize = 160;
/// Most allowlist rules and "don't ask" destinations.
pub const MAX_RULES: usize = 128;
/// Longest folder, session id, workspace or channel value in a rule.
const MAX_VALUE_LEN: usize = 1024;

/// Settings > Labs > Agent send gate. Off by default (owner decision R8).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Messaging {
    /// The Labs flag. Off: no gate hook is registered and nothing is gated.
    pub gate: bool,
    /// Extra tool patterns to gate, typed by the user (`mcp__...`, `*` wildcards).
    pub extra_tools: Vec<String>,
    /// Default patterns the user switched off.
    pub off_defaults: Vec<String>,
    /// Auto-approve rules. Only the user creates them; none by default (owner decision R5).
    pub allow: Vec<AllowRule>,
    /// Destinations whose Send skips the confirm step. The click on Send is never skipped.
    pub dont_ask: Vec<Destination>,
}

/// Where a send goes.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Destination {
    /// `slack`, `discord` or `other`.
    pub provider: String,
    /// Slack workspace or Discord server, when the call names one. `None` in a rule: any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    /// Channel id or name, or the DM user, as the call names it.
    pub channel: String,
}

/// Which sessions a rule covers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    /// One Patchroom session, by conversation id.
    #[default]
    Session,
    /// Every session whose folder is this folder or inside it.
    Folder,
}

/// An allowlist rule: sends from (session or folder) into (destination) need no card.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AllowRule {
    /// Session or folder.
    pub scope: Scope,
    /// The conversation id or the absolute folder path.
    pub target: String,
    /// Display name the user saw when making the rule (a session's name).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Where sends may go.
    pub destination: Destination,
}

/// Normalize a channel or workspace name for comparison: trim, drop a leading `#` or `@`,
/// lowercase.
#[must_use]
pub fn norm(s: &str) -> String {
    s.trim()
        .trim_start_matches(['#', '@'])
        .trim()
        .to_lowercase()
}

impl Destination {
    /// Does a rule's destination (`self`) cover the call's destination?
    #[must_use]
    pub fn covers(&self, call: &Destination) -> bool {
        if self.provider != call.provider || norm(&self.channel).is_empty() {
            return false;
        }
        if norm(&self.channel) != norm(&call.channel) {
            return false;
        }
        match &self.workspace {
            None => true,
            Some(w) => call
                .workspace
                .as_deref()
                .is_some_and(|c| norm(w) == norm(c)),
        }
    }

    fn valid(&self) -> bool {
        ["slack", "discord", "other"].contains(&self.provider.as_str())
            && !self.channel.trim().is_empty()
            && self.channel.len() <= MAX_VALUE_LEN
            && self
                .workspace
                .as_ref()
                .is_none_or(|w| w.len() <= MAX_VALUE_LEN)
    }
}

impl Messaging {
    /// Every pattern in force: the defaults the user kept, then the user's own.
    #[must_use]
    pub fn patterns(&self) -> Vec<String> {
        let mut v: Vec<String> = DEFAULT_SEND_TOOLS
            .iter()
            .filter(|p| !self.off_defaults.iter().any(|o| o == *p))
            .map(|p| (*p).to_owned())
            .collect();
        for p in &self.extra_tools {
            if !v.contains(p) {
                v.push(p.clone());
            }
        }
        v
    }

    /// Is this tool gated?
    #[must_use]
    pub fn gates(&self, tool: &str) -> bool {
        self.patterns().iter().any(|p| glob_match(p, tool))
    }

    /// The first allowlist rule that covers a send from `session` (conversation id) in
    /// `cwd` to `dest`.
    #[must_use]
    pub fn allowed_by(
        &self,
        session: &str,
        cwd: Option<&str>,
        dest: &Destination,
    ) -> Option<&AllowRule> {
        self.allow.iter().find(|r| {
            let scoped = match r.scope {
                Scope::Session => !r.target.is_empty() && r.target == session,
                Scope::Folder => cwd.is_some_and(|c| folder_contains(&r.target, c)),
            };
            scoped && r.destination.covers(dest)
        })
    }

    /// Does Send to `dest` skip the confirm step?
    #[must_use]
    pub fn dont_ask_for(&self, dest: &Destination) -> bool {
        self.dont_ask.iter().any(|d| d.covers(dest))
    }

    /// Check the user's input. Called from `Prefs::validated`.
    ///
    /// # Errors
    /// A bad pattern, too many rules, or a rule with an empty or unknown part.
    pub fn validate(&mut self) -> Result<(), PrefsError> {
        self.extra_tools.retain(|p| !p.trim().is_empty());
        for p in &mut self.extra_tools {
            *p = p.trim().to_owned();
        }
        self.extra_tools.dedup();
        if self.extra_tools.len() > MAX_PATTERNS || self.off_defaults.len() > MAX_PATTERNS {
            return Err(PrefsError("too many send-gate tool patterns".into()));
        }
        if let Some(bad) = self.extra_tools.iter().find(|p| !valid_pattern(p)) {
            return Err(PrefsError(format!(
                "send-gate pattern {bad:?} must start with mcp__ and use letters, digits, _ - . and *"
            )));
        }
        self.off_defaults
            .retain(|p| DEFAULT_SEND_TOOLS.contains(&p.as_str()));
        if self.allow.len() > MAX_RULES || self.dont_ask.len() > MAX_RULES {
            return Err(PrefsError("too many send-gate rules".into()));
        }
        for r in &self.allow {
            let target_ok = !r.target.trim().is_empty()
                && r.target.len() <= MAX_VALUE_LEN
                && (r.scope == Scope::Session || r.target.starts_with('/'));
            if !target_ok || !r.destination.valid() {
                return Err(PrefsError(
                    "an allowlist rule needs a session or absolute folder, a provider and a channel"
                        .into(),
                ));
            }
        }
        if self.dont_ask.iter().any(|d| !d.valid()) {
            return Err(PrefsError(
                "a don't-ask destination needs a provider and a channel".into(),
            ));
        }
        Ok(())
    }
}

/// Is `folder` the same as `cwd` or one of its parents? Compared by path components, so
/// `/a/b` does not contain `/a/bc`.
#[must_use]
pub fn folder_contains(folder: &str, cwd: &str) -> bool {
    let f = Path::new(folder.trim_end_matches('/'));
    !folder.trim().is_empty() && f.is_absolute() && Path::new(cwd).starts_with(f)
}

/// A user pattern Patchroom accepts: `mcp__` first, then letters, digits, `_ - . *`.
#[must_use]
pub fn valid_pattern(p: &str) -> bool {
    p.len() <= MAX_PATTERN_LEN
        && p.starts_with("mcp__")
        && p.len() > "mcp__".len()
        && p.chars()
            .all(|c| c.is_ascii_alphanumeric() || "_-.*".contains(c))
}

/// Glob match with `*` only, case-sensitive, whole string.
#[must_use]
pub fn glob_match(pattern: &str, name: &str) -> bool {
    let p = pattern.as_bytes();
    let n = name.as_bytes();
    let (mut pi, mut ni) = (0, 0);
    let (mut star, mut mark) = (None, 0);
    while ni < n.len() {
        if pi < p.len() && p[pi] != b'*' && p[pi] == n[ni] {
            pi += 1;
            ni += 1;
        } else if pi < p.len() && p[pi] == b'*' {
            star = Some(pi);
            mark = ni;
            pi += 1;
        } else if let Some(s) = star {
            pi = s + 1;
            mark += 1;
            ni = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == b'*' {
        pi += 1;
    }
    pi == p.len()
}

/// The Claude Code hook `matcher` for these patterns: one anchored regex. `None` when there
/// is nothing to gate.
#[must_use]
pub fn matcher_regex(patterns: &[String]) -> Option<String> {
    let parts: Vec<String> = patterns
        .iter()
        .filter(|p| valid_pattern(p) || DEFAULT_SEND_TOOLS.contains(&p.as_str()))
        .map(|p| {
            let mut out = String::new();
            for c in p.chars() {
                match c {
                    '*' => out.push_str(".*"),
                    '.' => out.push_str("\\."),
                    c => out.push(c),
                }
            }
            out
        })
        .collect();
    if parts.is_empty() {
        return None;
    }
    Some(format!("^(?:{})$", parts.join("|")))
}

/// What a gated call does, for the card's verb.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    /// Post a message.
    Send,
    /// Reply in a thread.
    Reply,
    /// Schedule a message for later.
    Schedule,
    /// Add a reaction.
    React,
    /// Upload a file.
    Upload,
    /// Send a direct message.
    Dm,
    /// Edit a message or canvas.
    Edit,
    /// Delete a message.
    Delete,
    /// Create a canvas, forum post or webhook.
    Create,
}

/// The card's view of one gated call. Built from the tool input, never stored.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendInfo {
    /// What the call does.
    pub action: Action,
    /// Where it goes. `channel` may be empty when the call names no target.
    pub destination: Destination,
    /// Thread or parent message, when the call names one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
    /// Message text, when the call carries one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// The input field that holds the text, so an edit replaces exactly it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_field: Option<String>,
    /// Emoji of a reaction.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emoji: Option<String>,
    /// Files or attachments, by name or path.
    pub attachments: Vec<String>,
    /// When a scheduled message goes out, as the call gives it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
}

const WORKSPACE_KEYS: &[&str] = &[
    "workspace",
    "workspace_id",
    "team",
    "team_id",
    "teamId",
    "guild",
    "guild_id",
    "guildId",
    "server",
    "server_id",
    "serverId",
];
const CHANNEL_KEYS: &[&str] = &[
    "channel_id",
    "channelId",
    "channel",
    "channel_name",
    "channelName",
    "conversation_id",
    "conversationId",
    "forum_channel_id",
    "forumChannelId",
    "thread_channel_id",
];
const USER_KEYS: &[&str] = &[
    "user_id",
    "userId",
    "user",
    "recipient",
    "recipient_id",
    "to",
];
const THREAD_KEYS: &[&str] = &[
    "thread_ts",
    "threadTs",
    "thread_id",
    "threadId",
    "message_ts",
    "messageTs",
    "timestamp",
    "message_id",
    "messageId",
    "reply_to",
    "replyTo",
];
const TEXT_KEYS: &[&str] = &[
    "text",
    "message",
    "content",
    "markdown_text",
    "markdown",
    "body",
    "payload",
];
const FILE_KEYS: &[&str] = &[
    "file",
    "files",
    "file_path",
    "filePath",
    "filename",
    "file_name",
    "attachments",
    "path",
];
const EMOJI_KEYS: &[&str] = &["emoji", "reaction", "name", "emojis"];
const WHEN_KEYS: &[&str] = &["post_at", "postAt", "send_at", "sendAt", "schedule_time"];

fn scalar(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.trim().is_empty() => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn first(input: &Value, keys: &[&str]) -> Option<(String, String)> {
    keys.iter()
        .find_map(|k| input.get(*k).and_then(scalar).map(|v| ((*k).to_owned(), v)))
}

fn list(input: &Value, keys: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    for k in keys {
        match input.get(*k) {
            Some(Value::Array(a)) => {
                for x in a {
                    if let Some(s) = scalar(x) {
                        out.push(s);
                    } else if let Some(s) = ["name", "filename", "title", "url", "path"]
                        .iter()
                        .find_map(|f| x.get(*f).and_then(scalar))
                    {
                        out.push(s);
                    }
                }
            }
            Some(v) => out.extend(scalar(v)),
            None => {}
        }
    }
    out
}

/// The provider a tool name points at.
#[must_use]
pub fn provider_of(tool: &str) -> &'static str {
    let t = tool.to_lowercase();
    if t.contains("slack") {
        "slack"
    } else if t.contains("discord") {
        "discord"
    } else {
        "other"
    }
}

fn action_of(tool: &str, has_thread: bool, has_user_only: bool) -> Action {
    let t = tool.rsplit("__").next().unwrap_or(tool).to_lowercase();
    if t.contains("schedule") {
        Action::Schedule
    } else if t.contains("reaction") || t.contains("react") {
        Action::React
    } else if t.contains("delete") {
        Action::Delete
    } else if t.contains("edit") || t.contains("update") {
        Action::Edit
    } else if t.contains("upload") {
        Action::Upload
    } else if t.contains("create") || t.contains("webhook") && !t.contains("send") {
        Action::Create
    } else if t.contains("dm") || t.contains("private") || t.contains("direct") || has_user_only {
        Action::Dm
    } else if t.contains("reply") || has_thread {
        Action::Reply
    } else {
        Action::Send
    }
}

/// Describe a gated call for the approval card.
#[must_use]
pub fn describe(tool: &str, input: &Value) -> SendInfo {
    let provider = provider_of(tool).to_owned();
    let workspace = first(input, WORKSPACE_KEYS).map(|(_, v)| v);
    let channel = first(input, CHANNEL_KEYS).map(|(_, v)| v);
    let user = first(input, USER_KEYS).map(|(_, v)| v);
    let thread = first(input, THREAD_KEYS).map(|(_, v)| v);
    let text = first(input, TEXT_KEYS);
    let action = action_of(tool, thread.is_some(), channel.is_none() && user.is_some());
    let emoji = (action == Action::React)
        .then(|| list(input, EMOJI_KEYS))
        .filter(|e| !e.is_empty())
        .map(|e| e.join(" "));
    SendInfo {
        action,
        destination: Destination {
            provider,
            workspace,
            channel: channel.or(user).unwrap_or_default(),
        },
        thread,
        text_field: text.as_ref().map(|(k, _)| k.clone()),
        text: text.map(|(_, v)| v),
        emoji,
        attachments: list(input, FILE_KEYS),
        when: first(input, WHEN_KEYS).map(|(_, v)| v),
    }
}

/// The tool input with the message text replaced, for an edited send. `None` when the call
/// has no text field to replace.
#[must_use]
pub fn with_text(input: &Value, field: &str, text: &str) -> Option<Value> {
    let mut out = input.clone();
    let obj = out.as_object_mut()?;
    if !obj.get(field).is_some_and(Value::is_string) {
        return None;
    }
    obj.insert(field.to_owned(), Value::String(text.to_owned()));
    Some(out)
}

/// What Settings > Labs shows: the servers found and the default send-tool patterns.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scan {
    /// Slack and Discord servers in the files Claude Code reads.
    pub servers: Vec<DetectedServer>,
    /// [`DEFAULT_SEND_TOOLS`], so the UI never keeps its own copy.
    pub defaults: Vec<String>,
}

/// One Slack or Discord MCP server found in a file Claude Code reads.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedServer {
    /// The server key (or the plugin id for a plugin).
    pub name: String,
    /// `slack` or `discord`.
    pub provider: String,
    /// `user`, `project`, `local` (the user's per-project entry) or `plugin`.
    pub source: String,
    /// The file it came from.
    pub path: String,
    /// The tool-name prefix Claude Code gives its tools (`mcp__<key>__`).
    pub prefix: String,
    /// Default patterns that apply to this server's tools.
    pub gated: Vec<String>,
}

fn messaging_provider(name: &str, entry: &Value) -> Option<&'static str> {
    let mut hay = name.to_lowercase();
    for k in ["command", "url"] {
        if let Some(s) = entry.get(k).and_then(Value::as_str) {
            hay.push(' ');
            hay.push_str(&s.to_lowercase());
        }
    }
    if let Some(a) = entry.get("args").and_then(Value::as_array) {
        for s in a.iter().filter_map(Value::as_str) {
            hay.push(' ');
            hay.push_str(&s.to_lowercase());
        }
    }
    if hay.contains("slack") {
        Some("slack")
    } else if hay.contains("discord") {
        Some("discord")
    } else {
        None
    }
}

fn gated_for(provider: &str, prefix: &str) -> Vec<String> {
    DEFAULT_SEND_TOOLS
        .iter()
        .filter(|p| provider_of(p) == provider || p.contains(&provider[1..]))
        .filter_map(|p| p.rsplit("__").next())
        .map(|tool| format!("{prefix}{tool}"))
        .collect()
}

fn read_json(path: &Path) -> Option<Value> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > 32 * 1024 * 1024 {
        return None;
    }
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn servers_in(
    map: Option<&Value>,
    source: &str,
    path: &Path,
    prefix_of: &dyn Fn(&str) -> String,
    out: &mut Vec<DetectedServer>,
) {
    let Some(Value::Object(m)) = map else {
        return;
    };
    for (name, entry) in m {
        if let Some(provider) = messaging_provider(name, entry) {
            let prefix = prefix_of(name);
            out.push(DetectedServer {
                name: name.clone(),
                provider: provider.to_owned(),
                source: source.to_owned(),
                path: path.to_string_lossy().into_owned(),
                gated: gated_for(provider, &prefix),
                prefix,
            });
        }
    }
}

/// Scan, read only, the files Claude Code reads for MCP servers and plugins, and report the
/// Slack and Discord ones.
///
/// * `home_json`: the user's `~/.claude.json` (`mcpServers`, and `projects.<dir>.mcpServers`
///   for each project folder).
/// * `config_dir`: the Claude config dir (`settings.json` `enabledPlugins`, and each enabled
///   plugin's `.mcp.json` under `plugins/`).
/// * `projects`: folders of the user's sessions (`<dir>/.mcp.json`).
#[must_use]
pub fn detect_servers(
    home_json: Option<&Path>,
    config_dir: Option<&Path>,
    projects: &[PathBuf],
) -> Vec<DetectedServer> {
    let mut out = Vec::new();
    let plain = |n: &str| format!("mcp__{n}__");
    if let Some(path) = home_json {
        if let Some(v) = read_json(path) {
            servers_in(v.get("mcpServers"), "user", path, &plain, &mut out);
            for dir in projects {
                let key = dir.to_string_lossy();
                let entry = v.get("projects").and_then(|p| p.get(key.as_ref()));
                servers_in(
                    entry.and_then(|e| e.get("mcpServers")),
                    "local",
                    path,
                    &plain,
                    &mut out,
                );
            }
        }
    }
    for dir in projects {
        let path = dir.join(".mcp.json");
        if let Some(v) = read_json(&path) {
            servers_in(v.get("mcpServers"), "project", &path, &plain, &mut out);
        }
    }
    if let Some(cfg) = config_dir {
        let settings = cfg.join("settings.json");
        let enabled: Vec<String> = read_json(&settings)
            .and_then(|v| v.get("enabledPlugins").cloned())
            .and_then(|v| match v {
                Value::Object(m) => Some(
                    m.into_iter()
                        .filter(|(_, on)| on.as_bool() == Some(true))
                        .map(|(k, _)| k)
                        .collect(),
                ),
                _ => None,
            })
            .unwrap_or_default();
        let installed = read_json(&cfg.join("plugins").join("installed_plugins.json"));
        for id in enabled {
            let plugin = id.split('@').next().unwrap_or(&id).to_owned();
            let mut found = false;
            // Each install records its folder; its `.mcp.json` names the servers.
            let installs = installed
                .as_ref()
                .and_then(|v| v.get("plugins"))
                .and_then(|p| p.get(&id))
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for inst in installs {
                let Some(dir) = inst.get("installPath").and_then(Value::as_str) else {
                    continue;
                };
                let mcp = Path::new(dir).join(".mcp.json");
                if let Some(v) = read_json(&mcp) {
                    let map = v.get("mcpServers").or(Some(&v));
                    let before = out.len();
                    let pl = plugin.clone();
                    let prefix = move |n: &str| format!("mcp__plugin_{pl}_{n}__");
                    servers_in(map, "plugin", &mcp, &prefix, &mut out);
                    found |= out.len() > before;
                }
            }
            if !found {
                if let Some(provider) = messaging_provider(&plugin, &Value::Null) {
                    let prefix = format!("mcp__plugin_{plugin}_*__");
                    out.push(DetectedServer {
                        name: id.clone(),
                        provider: provider.to_owned(),
                        source: "plugin".into(),
                        path: settings.to_string_lossy().into_owned(),
                        gated: gated_for(provider, &prefix),
                        prefix,
                    });
                }
            }
        }
    }
    out.sort_by(|a, b| (&a.provider, &a.name).cmp(&(&b.provider, &b.name)));
    out.dedup_by(|a, b| a.prefix == b.prefix && a.source == b.source);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn m() -> Messaging {
        Messaging {
            gate: true,
            ..Messaging::default()
        }
    }

    #[test]
    fn glob_matches_whole_names() {
        assert!(glob_match(
            "mcp__*slack*__slack_send_message",
            "mcp__slack__slack_send_message"
        ));
        assert!(glob_match(
            "mcp__*slack*__slack_send_message",
            "mcp__plugin_slack_slack__slack_send_message"
        ));
        assert!(!glob_match(
            "mcp__*slack*__slack_send_message",
            "mcp__slack__slack_send_message_x"
        ));
        assert!(!glob_match(
            "mcp__*slack*__slack_send_message",
            "xmcp__slack__slack_send_message"
        ));
        assert!(glob_match("a*", "a"));
        assert!(glob_match("*", ""));
        assert!(!glob_match("a", ""));
    }

    #[test]
    fn default_matcher_gates_sends_and_passes_reads() {
        let g = m();
        for t in [
            "mcp__plugin_slack_slack__slack_send_message",
            "mcp__claude_ai_Slack__slack_send_message",
            "mcp__plugin_slack_slack__slack_complete_file_upload",
            "mcp__slack__slack_schedule_message",
            "mcp__slack__slack_add_reaction",
            "mcp__slack__slack_post_message",
            "mcp__slack__slack_reply_to_thread",
            "mcp__slack__conversations_add_message",
            "mcp__discord__send-message",
            "mcp__discord-mcp__send_private_message",
            "mcp__discord__discord_send_dm",
        ] {
            assert!(g.gates(t), "{t} should be gated");
        }
        for t in [
            "mcp__slack__slack_search_public",
            "mcp__slack__slack_read_channel",
            "mcp__slack__slack_read_thread",
            "mcp__plugin_slack_slack__slack_get_reactions",
            "mcp__discord__discord_read_messages",
            "mcp__slack__slack_search_users",
            "mcp__discord__read-messages",
            "mcp__discord__get_server_info",
            "Bash",
            "mcp__github__send_message",
        ] {
            assert!(!g.gates(t), "{t} should pass");
        }
    }

    #[test]
    fn user_patterns_add_and_defaults_can_be_switched_off() {
        let mut g = m();
        g.extra_tools = vec!["mcp__teams__post*".into()];
        g.off_defaults = vec!["mcp__*__slack_add_reaction".into()];
        assert!(g.gates("mcp__teams__post_message"));
        assert!(!g.gates("mcp__slack__slack_add_reaction"));
        assert!(g.validate().is_ok());
        g.extra_tools = vec!["Bash".into()];
        assert!(g.validate().is_err(), "built-in tools are not send tools");
        g.extra_tools = vec!["mcp__x__a(b)".into()];
        assert!(g.validate().is_err());
    }

    #[test]
    fn matcher_regex_is_anchored_and_escaped() {
        let r =
            matcher_regex(&["mcp__*__slack_send_message".into(), "mcp__a.b__x".into()]).unwrap();
        assert_eq!(r, "^(?:mcp__.*__slack_send_message|mcp__a\\.b__x)$");
        assert_eq!(matcher_regex(&[]), None);
        // Junk never reaches the regex.
        assert_eq!(matcher_regex(&["(.*)".into()]), None);
        let all = matcher_regex(&m().patterns()).unwrap();
        assert!(all.starts_with("^(?:") && all.ends_with(")$"));
    }

    #[test]
    fn describes_a_slack_thread_reply_with_files() {
        let d = describe(
            "mcp__plugin_slack_slack__slack_send_message",
            &json!({"channel_id": "C123", "thread_ts": "1700.1", "message": "Ship it", "files": [{"name": "a.png"}]}),
        );
        assert_eq!(d.action, Action::Reply);
        assert_eq!(d.destination.provider, "slack");
        assert_eq!(d.destination.channel, "C123");
        assert_eq!(d.thread.as_deref(), Some("1700.1"));
        assert_eq!(d.text.as_deref(), Some("Ship it"));
        assert_eq!(d.text_field.as_deref(), Some("message"));
        assert_eq!(d.attachments, vec!["a.png"]);
    }

    #[test]
    fn describes_discord_dm_reaction_and_schedule() {
        let dm = describe(
            "mcp__discord__send_private_message",
            &json!({"userId": "42", "message": "hi"}),
        );
        assert_eq!(dm.action, Action::Dm);
        assert_eq!(dm.destination.channel, "42");
        let r = describe(
            "mcp__slack__slack_add_reaction",
            &json!({"channel_id": "C1", "timestamp": "1.2", "name": "tada"}),
        );
        assert_eq!(r.action, Action::React);
        assert_eq!(r.emoji.as_deref(), Some("tada"));
        let s = describe(
            "mcp__slack__slack_schedule_message",
            &json!({"channel_id": "C1", "text": "later", "post_at": 1_900_000_000}),
        );
        assert_eq!(s.action, Action::Schedule);
        assert_eq!(s.when.as_deref(), Some("1900000000"));
        let g = describe(
            "mcp__discord__discord_send",
            &json!({"guildId": "G", "channelId": "general", "message": "x"}),
        );
        assert_eq!(g.destination.workspace.as_deref(), Some("G"));
    }

    #[test]
    fn with_text_replaces_only_the_text_field() {
        let input = json!({"channel_id": "C1", "message": "old", "files": []});
        let out = with_text(&input, "message", "new").unwrap();
        assert_eq!(
            out,
            json!({"channel_id": "C1", "message": "new", "files": []})
        );
        assert!(with_text(&input, "nope", "x").is_none());
        assert!(with_text(&json!("str"), "message", "x").is_none());
    }

    #[test]
    fn allowlist_needs_explicit_rules_and_matches_scope_and_destination() {
        let mut g = m();
        let dest = Destination {
            provider: "slack".into(),
            workspace: None,
            channel: "#bots".into(),
        };
        assert!(
            g.allowed_by("dm-1", Some("/Users/alex/p"), &dest).is_none(),
            "nothing by default"
        );
        g.allow.push(AllowRule {
            scope: Scope::Folder,
            target: "/Users/alex/p".into(),
            label: None,
            destination: Destination {
                provider: "slack".into(),
                workspace: None,
                channel: "bots".into(),
            },
        });
        assert!(g
            .allowed_by("dm-1", Some("/Users/alex/p/sub"), &dest)
            .is_some());
        assert!(g
            .allowed_by("dm-1", Some("/Users/alex/px"), &dest)
            .is_none());
        assert!(g.allowed_by("dm-1", None, &dest).is_none());
        let other = Destination {
            channel: "general".into(),
            ..dest.clone()
        };
        assert!(g
            .allowed_by("dm-1", Some("/Users/alex/p"), &other)
            .is_none());
        let discord = Destination {
            provider: "discord".into(),
            ..dest.clone()
        };
        assert!(g
            .allowed_by("dm-1", Some("/Users/alex/p"), &discord)
            .is_none());
        g.allow = vec![AllowRule {
            scope: Scope::Session,
            target: "dm-2".into(),
            label: Some("Release".into()),
            destination: Destination {
                provider: "slack".into(),
                workspace: Some("T1".into()),
                channel: "bots".into(),
            },
        }];
        assert!(
            g.allowed_by("dm-2", None, &dest).is_none(),
            "rule names a workspace"
        );
        let in_t1 = Destination {
            workspace: Some("t1".into()),
            ..dest.clone()
        };
        assert!(g.allowed_by("dm-2", None, &in_t1).is_some());
        assert!(g.allowed_by("dm-1", None, &in_t1).is_none());
    }

    #[test]
    fn dont_ask_and_rule_validation() {
        let mut g = m();
        let dest = Destination {
            provider: "slack".into(),
            workspace: None,
            channel: "C1".into(),
        };
        assert!(!g.dont_ask_for(&dest));
        g.dont_ask.push(dest.clone());
        assert!(g.dont_ask_for(&dest));
        assert!(g.validate().is_ok());
        g.allow.push(AllowRule {
            scope: Scope::Folder,
            target: "relative/dir".into(),
            label: None,
            destination: dest.clone(),
        });
        assert!(g.validate().is_err());
        g.allow[0].target = "/abs".into();
        g.allow[0].destination.channel = " ".into();
        assert!(g.validate().is_err());
    }

    #[test]
    fn json_shape_is_camel_case_and_off_by_default() {
        let v = serde_json::to_value(Messaging::default()).unwrap();
        assert_eq!(
            v,
            json!({"gate": false, "extraTools": [], "offDefaults": [], "allow": [], "dontAsk": []})
        );
        let rule: AllowRule = serde_json::from_value(json!({
            "scope": "folder", "target": "/a", "destination": {"provider": "discord", "channel": "bots"}
        }))
        .unwrap();
        assert_eq!(rule.scope, Scope::Folder);
    }

    #[test]
    fn detects_servers_read_only() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("claude.json");
        let proj = tmp.path().join("proj");
        let cfg = tmp.path().join("cfg");
        std::fs::create_dir_all(&proj).unwrap();
        std::fs::create_dir_all(cfg.join("plugins")).unwrap();
        let plugin_dir = tmp.path().join("plugdir");
        std::fs::create_dir_all(&plugin_dir).unwrap();
        std::fs::write(
            &home,
            json!({
                "mcpServers": {"discord": {"command": "npx", "args": ["discordmcp"]}, "github": {"command": "gh-mcp"}},
                "projects": {proj.to_string_lossy(): {"mcpServers": {"team-chat": {"url": "https://mcp.slack.com/mcp"}}}}
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            proj.join(".mcp.json"),
            json!({"mcpServers": {"slack": {"type": "http", "url": "https://mcp.slack.com/mcp"}}})
                .to_string(),
        )
        .unwrap();
        std::fs::write(
            cfg.join("settings.json"),
            json!({"enabledPlugins": {"slack@claude-plugins-official": true, "other@x": true}})
                .to_string(),
        )
        .unwrap();
        std::fs::write(
            cfg.join("plugins/installed_plugins.json"),
            json!({"plugins": {"slack@claude-plugins-official": [{"installPath": plugin_dir.to_string_lossy()}]}}).to_string(),
        )
        .unwrap();
        std::fs::write(
            plugin_dir.join(".mcp.json"),
            json!({"slack": {"type": "http", "url": "https://mcp.slack.com/mcp"}}).to_string(),
        )
        .unwrap();
        let before: Vec<_> = [&home, &proj.join(".mcp.json"), &cfg.join("settings.json")]
            .iter()
            .map(|p| std::fs::read(p).unwrap())
            .collect();
        let found = detect_servers(Some(&home), Some(&cfg), std::slice::from_ref(&proj));
        let names: Vec<_> = found
            .iter()
            .map(|d| (d.source.as_str(), d.prefix.as_str()))
            .collect();
        assert!(names.contains(&("user", "mcp__discord__")), "{names:?}");
        assert!(names.contains(&("local", "mcp__team-chat__")), "{names:?}");
        assert!(names.contains(&("project", "mcp__slack__")), "{names:?}");
        assert!(
            names.contains(&("plugin", "mcp__plugin_slack_slack__")),
            "{names:?}"
        );
        assert!(!found.iter().any(|d| d.name == "github"));
        let plug = found.iter().find(|d| d.source == "plugin").unwrap();
        assert!(plug
            .gated
            .contains(&"mcp__plugin_slack_slack__slack_send_message".to_owned()));
        let after: Vec<_> = [&home, &proj.join(".mcp.json"), &cfg.join("settings.json")]
            .iter()
            .map(|p| std::fs::read(p).unwrap())
            .collect();
        assert_eq!(before, after, "detection never writes");
        assert!(detect_servers(None, None, &[]).is_empty());
    }
}
