// server.js — Phone Tennis server.
// Node + Express (static files) + ws (WebSocket rooms).
// No database, no accounts. Everything in memory.
// Run: npm install && npm start   -> http://localhost:3000
// The server is only a relay + room manager. The PC display client
// owns the game simulation; phones only send swings / sensor data.
const express = require('express');
const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const RECONNECT_GRACE_MS = 30000;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));
// Any unknown route -> display page (lets /controller?room=XXXX work on refresh)
app.get('/controller', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'controller.html')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// --- Room state ---------------------------------------------------------
// rooms: Map<code, {
//   code, display: ws|null, displayAlive: bool,
//   players: [ {ws, connected, lastSeen, timeout} | null, same for P2 ],
//   createdAt
// }>
const rooms = new Map();

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O — avoids confusion
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[Math.floor(Math.random() * letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}
function getOrCreateRoom(code) {
  if (code && rooms.has(code.toUpperCase())) return rooms.get(code.toUpperCase());
  const room = { code: code ? code.toUpperCase() : makeCode(), display: null, players: [null, null], createdAt: Date.now() };
  rooms.set(room.code, room);
  return room;
}
function send(ws, obj) {
  if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); } catch { /* socket gone */ } }
}
function broadcastToRoom(room, obj, except) {
  send(room.display, obj);
  room.players.forEach(p => { if (p && p.ws && p.ws !== except) send(p.ws, obj); });
}
function roomStatus(room) {
  return {
    type: 'room-status',
    code: room.code,
    players: room.players.map((p, i) => ({
      index: i, connected: !!(p && p.connected), name: `Player ${i + 1}`
    })),
    displayConnected: !!room.display
  };
}
function notifyRoom(room) {
  const s = roomStatus(room);
  send(room.display, s);
  room.players.forEach(p => { if (p && p.ws) send(p.ws, s); });
}
// If a room is empty (no display, no players) for a while, drop it.
function maybeCleanup(room) {
  const anyone = room.display || room.players.some(p => p && p.connected);
  if (!anyone) setTimeout(() => {
    const stillEmpty = !room.display && !room.players.some(p => p && p.connected);
    if (stillEmpty) rooms.delete(room.code);
  }, 60000);
}

wss.on('connection', (ws) => {
  ws._room = null; ws._role = null; ws._playerIndex = null;
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    // --- Display joins / creates a room -------------------------------
    if (msg.type === 'join-display') {
      const room = getOrCreateRoom(msg.room);
      // If an old display is still attached, replace it (page refresh).
      if (room.display && room.display !== ws) { try { room.display.close(); } catch {} }
      room.display = ws; ws._room = room; ws._role = 'display';
      send(ws, { type: 'room-created', code: room.code });
      notifyRoom(room);
      return;
    }

    // --- Controller joins ----------------------------------------------
    if (msg.type === 'join-controller') {
      const code = (msg.room || '').toUpperCase();
      const room = rooms.get(code);
      if (!room) { send(ws, { type: 'error', message: 'Room not found. Check the 4-letter code on the PC.' }); return; }
      // Reconnect: same slot within grace period. The phone sends back
      // playerIndex + a client id it stored in localStorage.
      let idx = -1;
      if (typeof msg.playerIndex === 'number' && room.players[msg.playerIndex]) {
        const slot = room.players[msg.playerIndex];
        if (!slot.connected && slot.clientId && msg.clientId && slot.clientId === msg.clientId) idx = msg.playerIndex;
        else if (!slot.connected && Date.now() - slot.lastSeen < RECONNECT_GRACE_MS) idx = msg.playerIndex;
      }
      if (idx === -1) idx = room.players.findIndex(p => !p || !p.connected);
      if (idx === -1) { send(ws, { type: 'error', message: 'Room is full — two players already connected.' }); return; }
      const existing = room.players[idx];
      if (existing && existing.timeout) clearTimeout(existing.timeout);
      room.players[idx] = { ws, connected: true, lastSeen: Date.now(), clientId: msg.clientId || (existing && existing.clientId) || null, timeout: null };
      ws._room = room; ws._role = 'controller'; ws._playerIndex = idx;
      send(ws, { type: 'joined', playerIndex: idx, code: room.code, color: ['#22d3ee', '#f472b6'][idx] });
      notifyRoom(room);
      return;
    }

    const room = ws._room;
    if (!room) return;

    // --- Relay: controller -> display ----------------------------------
    if (ws._role === 'controller') {
      // swing / sensor / move / calibrate / ping — forward verbatim, tag the sender.
      if (['swing', 'sensor', 'move', 'ping'].includes(msg.type)) {
        msg.playerIndex = ws._playerIndex;
        send(room.display, msg);
        if (msg.type === 'ping') send(ws, { type: 'pong', t: msg.t });
      }
      return;
    }

    // --- Relay: display -> controllers ---------------------------------
    if (ws._role === 'display') {
      // hit feedback, score, state, game-over, pause — to one or both phones.
      if (['hit', 'score', 'state', 'game-over', 'pause', 'serve'].includes(msg.type)) {
        if (typeof msg.playerIndex === 'number') {
          const p = room.players[msg.playerIndex];
          if (p && p.ws) send(p.ws, msg);
        } else {
          room.players.forEach(p => { if (p && p.ws) send(p.ws, msg); });
        }
      }
      return;
    }
  });

  ws.on('close', () => {
    const room = ws._room;
    if (!room) return;
    if (ws._role === 'display') {
      room.display = null;
      broadcastToRoom(room, { type: 'display-gone' });
      maybeCleanup(room);
    }
    if (ws._role === 'controller' && typeof ws._playerIndex === 'number') {
      const slot = room.players[ws._playerIndex];
      if (slot && slot.ws === ws) {
        slot.connected = false; slot.ws = null; slot.lastSeen = Date.now();
        // Keep the slot for 30 s so the same phone can rejoin it.
        slot.timeout = setTimeout(() => {
          if (room.players[ws._playerIndex] === slot && !slot.connected) room.players[ws._playerIndex] = null;
          notifyRoom(room); maybeCleanup(room);
        }, RECONNECT_GRACE_MS);
        // Tell the display to pause immediately.
        send(room.display, { type: 'player-disconnected', playerIndex: ws._playerIndex });
        notifyRoom(room);
      }
    }
  });
  ws.on('error', () => { /* close handler does the cleanup */ });
});

server.listen(PORT, () => {
  console.log(`🎾 Phone Tennis running at http://localhost:${PORT}`);
  console.log(`   Display:    http://localhost:${PORT}/`);
  console.log(`   Controller: http://localhost:${PORT}/controller?room=XXXX`);
});
