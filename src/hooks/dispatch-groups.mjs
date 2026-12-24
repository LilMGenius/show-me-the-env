// The hooks agenv declares in the person's hooks.json: one per Codex event, each a call to the session's hook server. A person
// approves them once, so nothing here may follow a plugin's version or limits: the declaration is what the approval covers.

// The fields Codex 0.180.0 always sends for each event (codex-rs/hooks/schema/generated). A field that may be absent cannot be
// named, since a missing one fails the whole hook.
const COMMON = ['session_id', 'transcript_path', 'cwd', 'hook_event_name', 'model'];
const TURN = [...COMMON, 'turn_id', 'permission_mode'];
const TOOL = [...TURN, 'tool_name', 'tool_input'];
const FIELDS = {
  SessionStart: [...COMMON, 'permission_mode', 'source'],
  UserPromptSubmit: [...TURN, 'prompt'],
  PreToolUse: [...TOOL, 'tool_use_id'],
  PermissionRequest: TOOL,
  PostToolUse: [...TOOL, 'tool_use_id', 'tool_response'],
  PreCompact: [...COMMON, 'turn_id', 'trigger'],
  PostCompact: [...COMMON, 'turn_id', 'trigger'],
  SubagentStart: [...TURN, 'agent_id', 'agent_type'],
  SubagentStop: [...TURN, 'agent_id', 'agent_type', 'agent_transcript_path', 'stop_hook_active', 'last_assistant_message'],
  Stop: [...TURN, 'stop_hook_active', 'last_assistant_message'],
};
// Without an answer from the server these events refuse, because the guards behind them were not asked.
const REFUSES = new Set(['PreToolUse', 'PermissionRequest']);
// Twice the longest limit any installed hook declared on 2026-12-25 (60 s), so a plugin folder can be read once inside it.
const LIMIT_S = 120;
// The most context Codex takes from an MCP hook before it moves the rest to a file.
const CONTEXT_TOKENS = 10000;
const TAKES_CONTEXT = new Set(['SessionStart', 'SubagentStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse']);

export const SERVER_NAME = 'agenv_hooks';
export const isDispatchHook = (hook) => hook?.type === 'mcp_tool' && hook.server === SERVER_NAME;

export const dispatchGroups = () => Object.fromEntries(Object.entries(FIELDS).map(([event, fields]) => [event, {
  hooks: [{
    type: 'mcp_tool', server: SERVER_NAME, tool: 'run_hooks', timeout: LIMIT_S, statusMessage: 'agenv: running plugin hooks',
    input: Object.fromEntries(fields.map((field) => [field, '${' + field + '}'])),
    ...(REFUSES.has(event) ? { onFailure: 'block' } : {}),
    ...(TAKES_CONTEXT.has(event) ? { additionalContextLimit: CONTEXT_TOKENS } : {}),
  }],
}]));
