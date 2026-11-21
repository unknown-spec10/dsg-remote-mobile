// Group transcript rows into renderable blocks. Pure: no DOM, no app state.
//
// A turn's tool rows are not guaranteed to follow the assistant message that
// owns them: DSH records `tool/start`/`tool/end` events as they happen and the
// assistant message row only when the turn's prose is known, so durable history
// usually arrives as `[tools..., assistant]` while a live stream produces
// `[assistant, tools...]`. Both orders must collapse into the same single turn
// disclosure, or every tool becomes its own card in the transcript.

/**
 * @typedef {{ kind: 'item', item: object }} ItemBlock
 * @typedef {{ kind: 'turn', assistant: object|null, tools: object[] }} TurnBlock
 */

/**
 * Split transcript rows into item blocks and turn blocks.
 *
 * A boundary row (user/question/approval/error/system) closes the current turn.
 * Tools before their assistant row join it; tools after one stay with it; a
 * sequence of tools with no assistant row at all becomes an assistant-less turn
 * block (`assistant: null`) so it can still fold into one line.
 *
 * @param {readonly object[]} messages normalized transcript rows in order.
 * @returns {(ItemBlock|TurnBlock)[]}
 */
export function groupTurns(messages) {
  /** @type {(ItemBlock|TurnBlock)[]} */
  var blocks = []
  /** @type {TurnBlock|null} */
  var turn = null
  var list = Array.isArray(messages) ? messages : []
  for (var i = 0; i < list.length; i += 1) {
    var message = list[i]
    if (!message || typeof message !== 'object') continue
    if (message.kind === 'tool') {
      if (turn === null) {
        turn = { kind: 'turn', assistant: null, tools: [] }
        blocks.push(turn)
      }
      turn.tools.push(message)
      continue
    }
    if (message.kind === 'assistant') {
      if (turn !== null && turn.assistant === null) {
        /* Durable ordering: the prose row closes a turn its tools opened. */
        turn.assistant = message
      } else {
        turn = { kind: 'turn', assistant: message, tools: [] }
        blocks.push(turn)
      }
      continue
    }
    turn = null
    blocks.push({ kind: 'item', item: message })
  }
  return blocks
}
