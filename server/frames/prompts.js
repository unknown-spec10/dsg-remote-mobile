// prompts frame handlers. Mixed into RemoteMobileServer.prototype.
export const promptsFrameMethods = {
  async onPromptFrame(peer, frame, type) {
    const hasText = typeof frame.text === 'string' && frame.text.trim().length > 0
    const hasAttachments = Array.isArray(frame.attachments) && frame.attachments.length > 0
    if (typeof frame.sessionId !== 'string' || (!hasText && !hasAttachments)) {
      throw new Error('sessionId and text or attachments required')
    }
    await this.callBridge(
      'prompt',
      frame.sessionId,
      typeof frame.text === 'string' ? frame.text : '',
      typeof frame.requestId === 'string' ? frame.requestId : undefined,
      Array.isArray(frame.attachments) ? frame.attachments : undefined,
      frame.mode === 'steer' ? 'steer' : 'queue',
    )
    return
  },
  async onStopFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string') throw new Error('sessionId required')
    await this.callBridge('cancel', frame.sessionId)
    return
  },
}

export const promptsFrameMap = {
  'prompt': 'onPromptFrame',
  'stop': 'onStopFrame',
}
