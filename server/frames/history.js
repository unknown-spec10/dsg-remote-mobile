// history frame handlers. Mixed into RemoteMobileServer.prototype.
import { HISTORY_DEFAULT_LIMIT, HISTORY_MAX_LIMIT } from '../../protocol.js';
export const historyFrameMethods = {
  async onHistoryLoadFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string') throw new Error('sessionId required')
    const limit = Number.isInteger(frame.limit)
      ? Math.min(Math.max(frame.limit, 1), HISTORY_MAX_LIMIT)
      : HISTORY_DEFAULT_LIMIT
    const items = await this.callBridge('history', frame.sessionId, { limit })
    peer.sendObject({
      type: 'history',
      sessionId: frame.sessionId,
      items: Array.isArray(items) ? items : [],
      // Best effort: a full page means older events may exist.
      hasMore: Array.isArray(items) && items.length >= limit,
    })
    return
  },
}

export const historyFrameMap = {
  'history.load': 'onHistoryLoadFrame',
}
