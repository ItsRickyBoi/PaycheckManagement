const HEARTBEAT_MS = 25 * 1000;

function buildEventsHub() {
  const clientsByWorkspace = new Map();

  const heartbeat = setInterval(() => {
    for (const set of clientsByWorkspace.values()) {
      for (const res of set) {
        try {
          res.write(': ping\n\n');
        } catch {
          // client disconnected; close handler cleans up
        }
      }
    }
  }, HEARTBEAT_MS);
  if (typeof heartbeat.unref === 'function') {
    heartbeat.unref();
  }

  function removeClient(workspaceId, res) {
    const set = clientsByWorkspace.get(workspaceId);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) {
      clientsByWorkspace.delete(workspaceId);
    }
  }

  function subscribe(req, res) {
    const workspaceId = req.workspaceId;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    let set = clientsByWorkspace.get(workspaceId);
    if (!set) {
      set = new Set();
      clientsByWorkspace.set(workspaceId, set);
    }
    set.add(res);

    try {
      res.write('retry: 3000\n: connected\n\n');
    } catch {
      removeClient(workspaceId, res);
      return;
    }

    const cleanup = () => removeClient(workspaceId, res);
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  function publish(workspaceId, topic) {
    const set = clientsByWorkspace.get(workspaceId);
    if (!set || set.size === 0) return;
    const frame = `event: update\ndata: ${JSON.stringify({ topic })}\n\n`;
    for (const res of set) {
      try {
        res.write(frame);
      } catch {
        // ignore write errors on closing sockets
      }
    }
  }

  function closeAll() {
    clearInterval(heartbeat);
    for (const set of clientsByWorkspace.values()) {
      for (const res of set) {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    }
    clientsByWorkspace.clear();
  }

  return { subscribe, publish, closeAll };
}

module.exports = { buildEventsHub };
