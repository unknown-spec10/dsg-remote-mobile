// sessions frame handlers. Mixed into RemoteMobileServer.prototype.
export const sessionsFrameMethods = {
  async onSessionsListFrame(peer, frame, type) {
    const sessions = await this.callBridge('listSessions')
    peer.sendObject({
      type: 'sessions',
      sessions: Array.isArray(sessions) ? sessions : [],
      workspaces: await this.fetchWorkspaces(),
      activeSessionId: null,
    })
    return
  },
  async onSessionsOpenFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string') throw new Error('sessionId required')
    const opened = await this.callBridge('openSession', frame.sessionId)
    peer.sendObject({
      type: 'session.opened',
      session: opened?.session ?? null,
      history: opened?.history ?? [],
      queue: Array.isArray(opened?.queue) ? opened.queue : [],
      context: opened?.context ?? null,
    })
    return
  },
  async onSessionsCreateFrame(peer, frame, type) {
    const cwd = typeof frame.cwd === 'string' ? frame.cwd.trim() : ''
    const workspaceId = typeof frame.workspaceId === 'string' ? frame.workspaceId.trim() : ''
    const created = await this.callBridge('createSession', {
      preset: typeof frame.preset === 'string' ? frame.preset : undefined,
      // A project files the new Session under that Workspace; the Host rejects
      // both fields at once, so the project wins over the directory.
      workspaceId: workspaceId.length > 0 ? workspaceId : undefined,
      cwd: workspaceId.length === 0 && cwd.length > 0 ? cwd : undefined,
    })
    peer.sendObject({
      type: 'sessions',
      sessions: await this.fetchSessions(),
      workspaces: await this.fetchWorkspaces(),
      activeSessionId: created?.id ?? null,
    })
    // Creating a session is also opening it: send the same authoritative
    // session.opened payload the explicit open route uses, so the phone never
    // sits on a "Creating session…" timer waiting for a frame that never comes.
    if (typeof created?.id === 'string' && created.id.length > 0) {
      let opened = null
      try {
        opened = await this.callBridge('openSession', created.id)
      } catch {
        // The session exists even if the follow-up open failed; opening the
        // created row is better than leaving the phone on a create timeout.
        opened = null
      }
      peer.sendObject({
        type: 'session.opened',
        session: opened?.session ?? created,
        history: Array.isArray(opened?.history) ? opened.history : [],
        queue: Array.isArray(opened?.queue) ? opened.queue : [],
        context: opened?.context ?? null,
      })
    }
    return
  },
  async onSessionsSearchFrame(peer, frame, type) {
    if (typeof frame.query !== 'string') throw new Error('query required')
    const result = await this.callBridgeResult('searchSessions', frame.query)
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'sessions.found',
      query: result.value?.query ?? frame.query,
      results: Array.isArray(result.value?.results) ? result.value.results : [],
      hasMore: result.value?.hasMore === true,
    })
    return
  },
  async onSessionRenameFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string' || typeof frame.title !== 'string') {
      throw new Error('sessionId and title required')
    }
    const result = await this.callBridgeResult('renameSession', frame.sessionId, frame.title)
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    const sessions = await this.fetchSessions()
    const session = sessions.find((item) => item && item.id === frame.sessionId) ?? null
    this.broadcast({
      type: 'session.updated',
      sessionId: frame.sessionId,
      title: result.value?.title ?? frame.title,
      session,
    })
    this.broadcast({ type: 'sessions', sessions, workspaces: await this.fetchWorkspaces(), activeSessionId: null })
    return
  },
  async onSessionForkFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string') throw new Error('sessionId required')
    const atSeq = Number.isInteger(frame.atSeq) && frame.atSeq >= 0 ? frame.atSeq : undefined
    const result = await this.callBridgeResult('forkSession', frame.sessionId, atSeq)
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    const forkId = result.value?.sessionId
    this.broadcastSessionRefresh()
    if (typeof forkId !== 'string') return
    // Open the fork for the requesting phone through the normal path; the
    // other devices get the new row from the `sessions` refresh.
    try {
      const opened = await this.callBridge('openSession', forkId)
      peer.sendObject({
        type: 'session.opened',
        session: opened?.session ?? null,
        history: opened?.history ?? [],
        queue: Array.isArray(opened?.queue) ? opened.queue : [],
        context: opened?.context ?? null,
      })
    } catch (error) {
      peer.sendObject({
        type: 'error',
        code: 'internal',
        message: `the fork was created but could not be opened: ${error instanceof Error ? error.message : String(error)}`,
      })
    }
    return
  },
  async onSessionAttachFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string') throw new Error('sessionId required')
    if (typeof frame.workspaceId !== 'string') throw new Error('workspaceId required')
    const result = await this.callBridgeResult(
      'attachSessionToWorkspace',
      frame.sessionId,
      frame.workspaceId,
    )
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'session.attached',
      sessionId: frame.sessionId,
      workspaceId: result.value?.workspaceId ?? frame.workspaceId,
    })
    this.broadcastSessionRefresh()
    return
  },
  async onSessionUnpinFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string') throw new Error('sessionId required')
    const result = await this.callBridgeResult('setSessionPinned', frame.sessionId, type === 'session.pin')
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'session.pinned',
      sessionId: frame.sessionId,
      pinned: result.value?.pinned === true,
      archived: result.value?.archived === true,
    })
    this.broadcastSessionRefresh()
    return
  },
  async onSessionUnarchiveFrame(peer, frame, type) {
    if (typeof frame.sessionId !== 'string') throw new Error('sessionId required')
    const stopActivity = frame.stopActivity === true
    const result = await this.callBridgeResult(
      'setSessionArchived',
      frame.sessionId,
      type === 'session.archive',
      stopActivity,
    )
    if (!result.ok) {
      peer.sendObject({ type: 'error', code: result.code, message: result.message })
      return
    }
    peer.sendObject({
      type: 'session.archived',
      sessionId: frame.sessionId,
      archived: result.value?.archived === true,
      pinned: result.value?.pinned === true,
    })
    this.broadcastSessionRefresh()
    return
  },
}

export const sessionsFrameMap = {
  'sessions.list': 'onSessionsListFrame',
  'sessions.open': 'onSessionsOpenFrame',
  'sessions.create': 'onSessionsCreateFrame',
  'sessions.search': 'onSessionsSearchFrame',
  'session.rename': 'onSessionRenameFrame',
  'session.fork': 'onSessionForkFrame',
  'session.attach': 'onSessionAttachFrame',
  'session.pin': 'onSessionUnpinFrame',
  'session.unpin': 'onSessionUnpinFrame',
  'session.archive': 'onSessionUnarchiveFrame',
  'session.unarchive': 'onSessionUnarchiveFrame',
}
