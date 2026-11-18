// queue frame handlers. Mixed into RemoteMobileServer.prototype.
export const queueFrameMethods = {
  async onQueueListFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string') throw new Error('sessionId required')
    const result = await this.callBridgeResult('listQueue', frame.sessionId)
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'queue',
      sessionId: frame.sessionId,
      items: Array.isArray(result.value?.items) ? result.value.items : [],
      pendingInput: Array.isArray(result.value?.pendingInput) ? result.value.pendingInput : [],
      running: result.value?.running === true,
      active: result.value?.active === true,
    })
    return
  },
  async onQueueUpdateFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string' || typeof frame.itemId !== 'string') {
      throw new Error('sessionId and itemId required')
    }
    const action = frame.action === 'edit' || frame.action === 'remove' || frame.action === 'steer'
      ? frame.action
      : null
    if (action === null) throw new Error('action must be edit, remove or steer')
    const result = await this.callBridgeResult(
      'updateQueue',
      frame.sessionId,
      frame.itemId,
      action,
      typeof frame.text === 'string' ? frame.text : undefined,
    )
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    // Ack only to the requesting device; every device learns the new queue
    // from the bridge's own `queue.changed` push. Read the live state once
    // more so the ack carries the full queue-frame shape.
    const state = await this.callBridgeResult('listQueue', frame.sessionId)
    peer.sendObject({
      type: 'queue',
      sessionId: frame.sessionId,
      items: Array.isArray(result.value?.items) ? result.value.items : [],
      pendingInput: state.ok && Array.isArray(state.value?.pendingInput) ? state.value.pendingInput : [],
      running: state.ok ? state.value?.running === true : true,
      active: state.ok ? state.value?.active === true : true,
    })
    return
  },
}

export const queueFrameMap = {
  'queue.list': 'onQueueListFrame',
  'queue.update': 'onQueueUpdateFrame',
}
