// connection frame handlers. Mixed into RemoteMobileServer.prototype.
export const connectionFrameMethods = {
  async onPingFrame(peer, frame, type) {
    peer.sendObject({ type: 'pong', t: frame.t ?? 0 })
    return
  },
  async onClientVisibilityFrame(peer, frame, type) {
    // The SPA reports whether its page is visible (foreground). While any
    // phone page is visible no Web Push is sent; unknown/backgrounded is the
    // default so a phone that never reports still receives notifications.
    const visible = frame.visible === true
    this.deviceVisibility.set(peer.device.id, visible)
    peer.sendObject({ type: 'visibility', visible })
    return
  },
}

export const connectionFrameMap = {
  'ping': 'onPingFrame',
  'client.visibility': 'onClientVisibilityFrame',
}
