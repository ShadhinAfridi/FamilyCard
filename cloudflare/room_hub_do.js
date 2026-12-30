// FamilyCard Next-Stage Horizontal Scaling: Per-Room WebSocket Hibernation Durable Object
// Zero-poll real-time sync + atomic single-threaded claim locks (eliminates SSE polling & R2 CAS 412 contention).
// Bind in wrangler.toml when enabling:
//   [[durable_objects.bindings]]
//   name = "ROOM_HUB"
//   class_name = "RoomHubDO"
//   [[migrations]]
//   tag = "v1"
//   new_sqlite_classes = ["RoomHubDO"]

export class RoomHubDO {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.activeClaims = new Map();
  }

  async fetch(request) {
    const url = new URL(request.url);

    // 1. WebSocket Hibernation upgrade for zero-poll real-time room fan-out
    if (request.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      const peerId = String(url.searchParams.get('peerId') || '').slice(0, 32);
      const peerName = String(url.searchParams.get('peerName') || 'ডিভাইস').slice(0, 50);
      const peerClient = String(url.searchParams.get('peerClient') || 'web').slice(0, 24);

      this.ctx.acceptWebSocket(server, [peerId || 'anon']);
      server.serializeAttachment({ peerId, peerName, peerClient, connectedAt: Date.now() });

      const peers = this.listConnectedPeers();
      try {
        server.send(JSON.stringify({ type: 'hello', peers, serverTime: Date.now() }));
      } catch (_) {}
      this.broadcast({ type: 'peers', peers, serverTime: Date.now() }, server);
      return new Response(null, { status: 101, webSocket: client });
    }

    // 2. Internal broadcast endpoint called by Worker after any room mutation
    if (url.pathname === '/broadcast' && request.method === 'POST') {
      const payload = await request.json().catch(() => ({}));
      const delivered = this.broadcast({ type: 'sync', ...payload, serverTime: Date.now() });
      return Response.json({ ok: true, delivered });
    }

    // 3. Single-threaded atomic claim lock (zero R2 CAS retries)
    if (url.pathname === '/claim' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const appId = String(body.appId || '').trim();
      const actor = String(body.actor || 'operator').slice(0, 64);
      const force = Boolean(body.force);
      const now = Date.now();
      const cur = this.activeClaims.get(appId);
      if (!force && cur && cur.actor !== actor && (now - cur.atMs) < 15 * 60 * 1000) {
        return Response.json({ ok: false, locked: true, claimedBy: cur.actor, claimedAtMs: cur.atMs }, { status: 409 });
      }
      this.activeClaims.set(appId, { actor, atMs: now });
      this.broadcast({ type: 'claim', appId, actor, atMs: now });
      return Response.json({ ok: true, appId, claimedBy: actor, claimedAtMs: now });
    }

    if (url.pathname === '/release' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const appId = String(body.appId || '').trim();
      this.activeClaims.delete(appId);
      this.broadcast({ type: 'release', appId, atMs: Date.now() });
      return Response.json({ ok: true, appId });
    }

    return Response.json({ ok: true, peers: this.listConnectedPeers(), activeClaims: this.activeClaims.size });
  }

  webSocketMessage(ws, message) {
    try {
      const msg = JSON.parse(String(message || '{}'));
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', serverTime: Date.now() }));
      }
    } catch (_) {}
  }

  webSocketClose(ws) {
    try { ws.close(1000, 'closed'); } catch (_) {}
    this.broadcast({ type: 'peers', peers: this.listConnectedPeers(), serverTime: Date.now() });
  }

  listConnectedPeers() {
    const out = [];
    for (const ws of this.ctx.getWebSockets()) {
      const meta = ws.deserializeAttachment() || {};
      if (meta.peerId) out.push(meta);
    }
    return out;
  }

  broadcast(payload, excludeWs = null) {
    const raw = JSON.stringify(payload);
    let delivered = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (excludeWs && ws === excludeWs) continue;
      try {
        ws.send(raw);
        delivered++;
      } catch (_) {}
    }
    return delivered;
  }
}
