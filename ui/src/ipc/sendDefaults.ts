/**
 * A few of the backend's default send-tool patterns, for the mock IPC only. The real list comes
 * from `messaging_detect` (`DEFAULT_SEND_TOOLS` in `crates/patchroom-prefs/src/messaging.rs`).
 */
export const MOCK_SEND_DEFAULTS: string[] = [
  'mcp__*__slack_send_message',
  'mcp__*__slack_schedule_message',
  'mcp__*__slack_add_reaction',
  'mcp__*__slack_complete_file_upload',
  'mcp__*iscord*__send_message',
  'mcp__*iscord*__send_private_message',
  'mcp__*__discord_send',
];
