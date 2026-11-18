// settings frame handlers. Mixed into RemoteMobileServer.prototype.
export const settingsFrameMethods = {
  async onModelListFrame(peer, frame, type) {
    const models = await this.callBridge('listModels')
    peer.sendObject({ type: 'models', catalog: models?.catalog ?? [], current: models?.current ?? null })
    return
  },
  async onModelSelectFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string' || typeof frame.provider !== 'string' || typeof frame.model !== 'string') {
      throw new Error('sessionId, provider and model required')
    }
    await this.callBridge('selectModel', frame.sessionId, {
      provider: frame.provider,
      model: frame.model,
      reasoningEffort: frame.reasoningEffort ?? null,
    })
    return
  },
  async onPresetListFrame(peer, frame, type) {
    const presets = await this.callBridge('listPresets')
    peer.sendObject({ type: 'presets', presets: presets?.presets ?? [], current: presets?.current ?? null })
    return
  },
  async onPresetSelectFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string' || typeof frame.preset !== 'string') {
      throw new Error('sessionId and preset required')
    }
    await this.callBridge('selectPreset', frame.sessionId, frame.preset)
    return
  },
}

export const settingsFrameMap = {
  'model.list': 'onModelListFrame',
  'model.select': 'onModelSelectFrame',
  'preset.list': 'onPresetListFrame',
  'preset.select': 'onPresetSelectFrame',
}
