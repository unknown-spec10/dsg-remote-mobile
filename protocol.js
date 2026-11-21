// Shared wire constants and frame catalog.
//
// Imported by the Host server and by the dev mock so limits and the client
// frame surface cannot drift between them. This module has no side effects and
// no Host dependency; it is safe for both.
export const HISTORY_DEFAULT_LIMIT = 50
export const HISTORY_MAX_LIMIT = 500
export const MAX_UPLOAD_BYTES = 32 * 1024 * 1024
export const MAX_ATTACHMENTS = 10

/** Client → server frame types. Keep in sync with `server.js` and `PROTOCOL.md`. */
export const CLIENT_FRAME_TYPES = Object.freeze([
  'approval.answer',
  'changes.diff',
  'changes.list',
  'client.visibility',
  'commands.execute',
  'commands.list',
  'context.get',
  'history.load',
  'limits',
  'model.list',
  'model.select',
  'pending.list',
  'ping',
  'preset.list',
  'preset.select',
  'prompt',
  'question.answer',
  'question.cancel',
  'queue.list',
  'queue.update',
  'session.archive',
  'session.attach',
  'session.fork',
  'session.pin',
  'session.rename',
  'session.unarchive',
  'session.unpin',
  'sessions.create',
  'sessions.list',
  'sessions.open',
  'sessions.search',
  'stop',
  'subagents.history',
  'subagents.list',
])

/** Server → client frame types (documentation; `error`/`pong` are always sent). */
export const SERVER_FRAME_TYPES = Object.freeze([
  'approval.request',
  'approval.resolved',
  'assistant.delta',
  'assistant.end',
  'assistant.start',
  'changes',
  'changes.diff',
  'command.result',
  'commands',
  'context',
  'error',
  'history',
  'limits',
  'models',
  'pending',
  'pong',
  'presets',
  'question.request',
  'question.resolved',
  'queue',
  'queue.changed',
  'ready',
  'session.archived',
  'session.attached',
  'session.opened',
  'session.pinned',
  'session.status',
  'session.updated',
  'subagents',
  'subagents.changed',
  'subagent.history',
  'sessions',
  'sessions.found',
  'tool.end',
  'tool.start',
  'visibility',
])
