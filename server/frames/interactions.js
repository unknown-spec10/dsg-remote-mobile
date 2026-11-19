// interactions frame handlers. Mixed into RemoteMobileServer.prototype.
const interactionMethods = {
  async onApprovalAnswerFrame(peer, frame, type) {
    if (typeof frame.requestId !== 'string') throw new Error('requestId required')
    // Per-device permission: a device the owner restricted may not answer.
    if (peer.device.canApprove === false) {
      peer.sendObject({
        type: 'error',
        code: 'forbidden',
        message: 'this device is not allowed to answer approvals',
      })
      return
    }
    const decision = frame.decision === 'allow' ? 'allow' : frame.decision === 'reject' ? 'reject' : null
    if (decision === null) throw new Error('decision must be allow or reject')
    this.answerOrigins.set(frame.requestId, 'phone')
    let accepted
    try {
      accepted = await this.callBridge('answerApproval', frame.requestId, decision)
    } finally {
      this.answerOrigins.delete(frame.requestId)
    }
    this.appendDebug(`approval.answer req=${frame.requestId} decision=${decision} accepted=${accepted !== false}`)
    if (accepted === false) {
      peer.sendObject({ type: 'error', code: 'not-found', message: 'approval is no longer pending' })
    }
    return
  },
  async onQuestionAnswerFrame(peer, frame, type) {
    if (!Array.isArray(frame.answers)) throw new Error('answers required')
    const requestId = typeof frame.requestId === 'string' ? frame.requestId : undefined
    if (requestId !== undefined) this.answerOrigins.set(requestId, 'phone')
    let result
    try {
      result = await this.callBridge('answerQuestion', {
        requestId,
        sessionId: typeof frame.sessionId === 'string' ? frame.sessionId : undefined,
        callId: typeof frame.callId === 'string' ? frame.callId : undefined,
        answers: frame.answers,
      })
    } finally {
      if (requestId !== undefined) this.answerOrigins.delete(requestId)
    }
    if (result === false) {
      peer.sendObject({ type: 'error', code: 'not-found', message: 'the question is no longer open' })
    }
    return
  },
  async onQuestionCancelFrame(peer, frame, type) {
    const requestId = typeof frame.requestId === 'string' ? frame.requestId : undefined
    if (requestId === undefined) throw new Error('requestId required')
    const result = await this.callBridgeResult('cancelQuestion', {
      requestId,
      callId: typeof frame.callId === 'string' ? frame.callId : undefined,
    })
    if (!result.ok || result.value !== true) {
      peer.sendObject({ type: 'error', code: 'not-found', message: 'the question is no longer open' })
      return
    }
    this.appendDebug(`question.cancel req=${requestId}`)
    return
  },
}

export const interactionsFrameMethods = {
  ...interactionMethods,
  async onPendingListFrame(peer, frame, type) {
    peer.sendObject({ type: 'pending', ...this.pendingSnapshot() })
  },
}

export const interactionsFrameMap = {
  'approval.answer': 'onApprovalAnswerFrame',
  'question.answer': 'onQuestionAnswerFrame',
  'question.cancel': 'onQuestionCancelFrame',
  'pending.list': 'onPendingListFrame',
}
