// Subagent catalog/status frames. Read-only: the phone observes child sessions,
// it never prompts or interrupts them.
export const subagentsFrameMethods = {
  async onSubagentsListFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string' || frame.sessionId.length === 0) {
      throw new Error('sessionId required')
    }
    const result = await this.callBridgeResult('listSubagents', frame.sessionId)
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'subagents',
      sessionId: frame.sessionId,
      items: Array.isArray(result.value) ? result.value : [],
    })
  },

  async onSubagentsHistoryFrame(peer, frame, type) {
    if (typeof frame.subagentId !== 'string' || frame.subagentId.length === 0) {
      throw new Error('subagentId required')
    }
    if (typeof frame.sessionId !== 'string' || frame.sessionId.length === 0) {
      throw new Error('sessionId required')
    }
    const limit = Number.isInteger(frame.limit) ? Math.min(Math.max(frame.limit, 1), 200) : 100
    const result = await this.callBridgeResult(
      'subagentHistory',
      frame.sessionId,
      frame.subagentId,
      { limit },
    )
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'subagent.history',
      sessionId: typeof frame.sessionId === 'string' ? frame.sessionId : null,
      subagentId: frame.subagentId,
      items: Array.isArray(result.value) ? result.value : [],
    })
  },
}

export const subagentsFrameMap = {
  'subagents.list': 'onSubagentsListFrame',
  'subagents.history': 'onSubagentsHistoryFrame',
}
