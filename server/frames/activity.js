// activity frame handlers. Mixed into RemoteMobileServer.prototype.
export const activityFrameMethods = {
  async onContextGetFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string') throw new Error('sessionId required')
    const result = await this.callBridgeResult('contextFor', frame.sessionId)
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'context',
      sessionId: frame.sessionId,
      usedTokens: result.value?.usedTokens ?? null,
      pressureTokens: result.value?.pressureTokens ?? null,
      projectedTokens: result.value?.projectedTokens ?? null,
      contextWindow: result.value?.contextWindow ?? null,
      basis: typeof result.value?.basis === 'string' ? result.value.basis : 'unknown',
      tokenUsage: result.value?.tokenUsage ?? null,
    })
    return
  },
  async onChangesListFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string') throw new Error('sessionId required')
    const result = await this.callBridgeResult('changesList', frame.sessionId, frame.limit)
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'changes',
      sessionId: frame.sessionId,
      items: Array.isArray(result.value?.items) ? result.value.items : [],
    })
    return
  },
  async onChangesDiffFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string' || !Number.isInteger(frame.seq) || !Number.isInteger(frame.index)) {
      throw new Error('sessionId, seq and index required')
    }
    const result = await this.callBridgeResult('changesDiff', frame.sessionId, frame.seq, frame.index)
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'changes.diff',
      sessionId: frame.sessionId,
      seq: result.value?.seq ?? frame.seq,
      index: result.value?.index ?? frame.index,
      kind: typeof result.value?.kind === 'string' ? result.value.kind : 'text',
      path: typeof result.value?.path === 'string' ? result.value.path : '',
      coarse: result.value?.coarse === true,
      hunks: Array.isArray(result.value?.hunks) ? result.value.hunks : [],
    })
    return
  },
  async onCommandsListFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string') throw new Error('sessionId required')
    const result = await this.callBridgeResult('listCommands', frame.sessionId)
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'commands',
      sessionId: frame.sessionId,
      available: result.value?.available === true,
      items: Array.isArray(result.value?.items) ? result.value.items : [],
      reason: typeof result.value?.reason === 'string' ? result.value.reason : null,
    })
    return
  },
  async onCommandsExecuteFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string' || typeof frame.line !== 'string') {
      throw new Error('sessionId and line required')
    }
    const result = await this.callBridgeResult('executeCommand', frame.sessionId, frame.line)
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'command.result',
      sessionId: frame.sessionId,
      commandId: result.value?.commandId ?? null,
      name: typeof result.value?.name === 'string' ? result.value.name : '',
      kind: result.value?.kind === 'error' ? 'error' : 'success',
      text: typeof result.value?.text === 'string' ? result.value.text : null,
      sourceEventSeq: result.value?.sourceEventSeq ?? null,
    })
    return
  },
  async onLimitsFrame(peer, frame, type) {
    const result = await this.callBridgeResult('imageLimits')
    peer.sendObject({
      type: 'limits',
      image: result.ok && result.value && typeof result.value === 'object' ? result.value.image ?? null : null,
    })
    return
  },
}

export const activityFrameMap = {
  'context.get': 'onContextGetFrame',
  'changes.list': 'onChangesListFrame',
  'changes.diff': 'onChangesDiffFrame',
  'commands.list': 'onCommandsListFrame',
  'commands.execute': 'onCommandsExecuteFrame',
  'limits': 'onLimitsFrame',
}
