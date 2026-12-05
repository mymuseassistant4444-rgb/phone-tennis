// display.js — PC display client: three.js court + game simulation.
// The display OWNS the game. Phones only send {swing} / {sensor}.
// Server (server.js) is just a relay. Game logic is deterministic
// enough to test mentally: fixed timestep, one ball, one hit at a time.
import * as THREE from 'three';

const C = window.PHONE_TENNIS;
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);

// ---------------------------------------------------------------- state
const state = {
  phase: 'lobby',            // lobby | serve | rally | pointEnd | replay | over | paused
  prevPhase: 'lobby',
  mode: 'wall', difficulty: 'medium', matchLength: 'tennis', movementMode: 'phone',
  points: [0, 0],            // tennis points (0..3 = 0/15/30/40) or plain count in quick mode
  games: [0, 0],
  server: 0,                 // who serves next point
  receiver: 1,
  rally: 0, longestRally: parseInt(localStorage.getItem('pt-longest-rally') || '0', 10),
  wallHits: 0, wallBest: parseInt(localStorage.getItem('pt-wall-best') || '0', 10),
  camMove: { active: false, x: 0, z: 0, lastSeen: 0, calib: null }, // webcam body tracking (see startCameraTracking)
  keys: {},                  // keyboard arrows on the PC (exact control / testing)
  timeScale: 1, slowmoUntil: 0,
  shake: 0, muted: false,
  ballInPlay: false, bounces: 0, lastHitter: -1,
  hitZoneEnterAt: 0,         // ms when ball entered current hitter's zone
  serveWait: false,
  replayFrames: [], recording: [],
  aiTimer: null,
  playersConnected: [false, false],
  pingMs: null, lastPingSent: 0,
  sensor: [{}, {}],          // latest sensor frame per player (racket tilt)
  demo: false,
};
$('best-rally').textContent = state.longestRally;

// ------------------------------------------------------------- WebSocket
const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
const ws = new WebSocket(`${proto}//${location.host}`);
let roomCode = new URLSearchParams(location.search).get('room') || '';
ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'join-display', room: roomCode || undefined })));
ws.addEventListener('message', (e) => {
  let m; try { m = JSON.parse(e.data); } catch { return; }
  if (m.type === 'room-created') {
    roomCode = m.code;
    const url = `${location.origin}/controller?room=${roomCode}`;
    $('room-code').textContent = roomCode;
    $('join-url').textContent = url;
    // QRCode comes from the CDN in index.html; if it failed to load, the code text still works.
    try { new QRCode($('qrcode'), { text: url, width: 180, height: 180, correctLevel: QRCode.CorrectLevel.M }); }
    catch { $('qrcode').textContent = 'QR failed to load — type the code above'; }
  }
  if (m.type === 'room-status') {
    state.playersConnected = m.players.map(p => p.connected);
    m.players.forEach((p, i) => {
      const el = $('ps' + (i + 1));
      el.classList.toggle('on', p.connected);
      el.innerHTML = `<span class="dot"></span> Player ${i + 1} — ${p.connected ? 'connected ✅' : 'waiting…'}`;
    });
  }
  if (m.type === 'swing') onSwing(m.playerIndex, m);
  if (m.type === 'sensor') { m._t = Date.now(); state.sensor[m.playerIndex] = m; }
  if (m.type === 'move') onStepMove(m.playerIndex, m);
  if (m.type === 'pong') { state.pingMs = Date.now() - m.t; $('ping').textContent = `ping ${state.pingMs} ms`; }
  if (m.type === 'player-disconnected') {
    popup(`PLAYER ${m.playerIndex + 1} DROPPED`, 'Reconnecting… (30 s)');
    if (state.phase === 'rally' || state.phase === 'serve') pauseGame(true);
  }
});
setInterval(() => { if (ws.readyState === 1) { state.lastPingSent = Date.now(); ws.send(JSON.stringify({ type: 'ping', t: state.lastPingSent })); } }, C.PING_INTERVAL_MS);
function sendToPhone(playerIndex, obj) { if (ws.readyState === 1) ws.send(JSON.stringify({ ...obj, playerIndex })); }
function sendScoreToPhones() {
  sendToPhone(0, { type: 'score', score: scoreText(), points: state.points, games: state.games });
  sendToPhone(1, { type: 'score', score: scoreText(), points: state.points, games: state.games });
}

// ----------------------------------------------------------------- audio
// All sounds are synthesised with WebAudio — no audio files needed.
let audioCtx = null;
function ac() { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); return audioCtx; }
function tone(freq, dur, type = 'sine', vol = 0.2, when = 0) {
  if (state.muted) return;
  try {
    const c = ac(), o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, c.currentTime + when);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + when + dur);
    o.connect(g).connect(c.destination); o.start(c.currentTime + when); o.stop(c.currentTime + when + dur);
  } catch {}
}
function noise(dur, vol = 0.25, freq = 1200) {
  if (state.muted) return;
  try {
    const c = ac(), len = c.sampleRate * dur, buf = c.createBuffer(1, len, c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = c.createBufferSource(); src.buffer = buf;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq;
    const g = c.createGain(); g.gain.value = vol;
    src.connect(f).connect(g).connect(c.destination); src.start();
  } catch {}
}
const sfx = {
  hit: (power = 0.5) => { noise(0.08, 0.3 + power * 0.3, 900); tone(180, 0.09, 'triangle', 0.25); },
  bounce: () => tone(220, 0.07, 'sine', 0.18),
  net: () => noise(0.15, 0.2, 400),
  cheer: () => { noise(0.9, 0.16, 2500); tone(523, 0.3, 'sine', 0.08, 0); tone(659, 0.3, 'sine', 0.08, 0.1); tone(784, 0.4, 'sine', 0.08, 0.2); },
  jingle: () => { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.18, 'sine', 0.15, i * 0.09)); },
  perfect: () => { tone(1046, 0.12, 'sine', 0.2); tone(1568, 0.2, 'sine', 0.2, 0.08); },
};

// -------------------------------------------------------------- three.js
const container = $('game-container');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5)); // perf cap
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87b5e0);
scene.fog = new THREE.Fog(0x87b5e0, 45, 110);

const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 200);
const CAM_HOME = new THREE.Vector3(0, 9.5, 17.5);   // behind P1 baseline, elevated
camera.position.copy(CAM_HOME);
camera.lookAt(0, 0.5, -2);

scene.add(new THREE.AmbientLight(0xffffff, 0.55));
const sun = new THREE.DirectionalLight(0xfff2d9, 1.6);
sun.position.set(12, 22, 8);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);                 // perf: 1024, not 2048
sun.shadow.camera.left = -20; sun.shadow.camera.right = 20;
sun.shadow.camera.top = 20; sun.shadow.camera.bottom = -20;
scene.add(sun);

// Court: blue playing area on green surround, white lines as thin boxes.
const mat = (c, r = 0.9) => new THREE.MeshStandardMaterial({ color: c, roughness: r });
function box(w, h, d, color, x, y, z, shadow = false) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color));
  m.position.set(x, y, z); m.receiveShadow = true; if (shadow) m.castShadow = true;
  scene.add(m); return m;
}
box(60, 0.1, 44, 0x2e7d4f, 0, -0.05, 0);                       // surround
box(C.COURT_WIDTH + 3, 0.12, C.COURT_LENGTH + 4, 0x2f6fb2, 0, 0, 0); // blue court
// Lines (white, slightly raised so they never z-fight)
const line = (w, d, x, z) => box(w, 0.02, d, 0xffffff, x, 0.07, z);
line(C.COURT_WIDTH, 0.12, 0, -C.COURT_LENGTH / 2); line(C.COURT_WIDTH, 0.12, 0, C.COURT_LENGTH / 2);
line(0.12, C.COURT_LENGTH, -C.COURT_WIDTH / 2, 0); line(0.12, C.COURT_LENGTH, C.COURT_WIDTH / 2, 0);
line(C.SINGLES_WIDTH, 0.1, 0, -C.COURT_LENGTH / 2 + 0.05); // singles sidelines are visual only here
line(C.COURT_WIDTH, 0.1, 0, -C.SERVICE_LINE_Z); line(C.COURT_WIDTH, 0.1, 0, C.SERVICE_LINE_Z);
line(0.1, C.SERVICE_LINE_Z * 2, 0, 0); // centre service line
// Net
const net = new THREE.Mesh(new THREE.BoxGeometry(C.COURT_WIDTH + 1, C.NET_HEIGHT, 0.08),
  new THREE.MeshStandardMaterial({ color: 0x111111, transparent: true, opacity: 0.55 }));
net.position.set(0, C.NET_HEIGHT / 2, 0); scene.add(net);
box(0.12, C.NET_HEIGHT, 0.12, 0xdddddd, -C.COURT_WIDTH / 2, C.NET_HEIGHT / 2, 0);
box(0.12, C.NET_HEIGHT, 0.12, 0xdddddd, C.COURT_WIDTH / 2, C.NET_HEIGHT / 2, 0);
// Training wall: a big brick wall behind the far baseline. The player
// hits the ball at it and it comes straight back. Hidden unless the
// mode is training (wall).
const wall = new THREE.Group();
{
  const w = box(C.WALL_WIDTH, C.WALL_HEIGHT, 0.4, 0xb45309, 0, C.WALL_HEIGHT / 2, C.WALL_Z, true);
  wall.add(w);
  // Brick lines so it reads as a wall, not a slab.
  for (let y = 0.5; y < C.WALL_HEIGHT; y += 0.5) {
    const l = new THREE.Mesh(new THREE.BoxGeometry(C.WALL_WIDTH, 0.04, 0.42), mat(0x92400e));
    l.position.set(0, y, C.WALL_Z); wall.add(l);
  }
  const label = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.9, 0.1), mat(0xfde047));
  label.position.set(0, C.WALL_HEIGHT - 0.6, C.WALL_Z + 0.25); wall.add(label);
}
wall.visible = false; scene.add(wall);
[[-16, -14], [16, -14], [-16, 14], [16, 14]].forEach(([x, z]) => box(6, 3, 18, 0x475569, x, 1.5, z));
// A few clouds (flat white blobs) for the sky.
for (let i = 0; i < 5; i++) {
  const cl = new THREE.Mesh(new THREE.SphereGeometry(rand(2, 3.5), 8, 6), mat(0xffffff, 1));
  cl.scale.y = 0.45; cl.position.set(rand(-30, 30), rand(16, 22), rand(-30, 10)); scene.add(cl);
}

// Players: primitives only — capsule body, sphere head, racket (torus + handle).
function makePlayer(color, isP1) {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.42, 0.9, 4, 10), mat(color));
  body.position.y = 1.05; body.castShadow = true; g.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 14, 12), mat(0xf2c89b));
  head.position.y = 2.05; head.castShadow = true; g.add(head);
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.34, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat(color));
  cap.position.y = 2.1; g.add(cap);
  // Legs — pivoted at the hip so the run animation can swing them.
  // This is what makes the movement look organised: when the player
  // runs, the legs actually alternate; when they stop, they settle.
  function leg(x) {
    const pivot = new THREE.Group();
    pivot.position.set(x, 0.62, 0);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.09, 0.62, 8), mat(0x1e293b));
    m.position.y = -0.31; m.castShadow = true; pivot.add(m); g.add(pivot); return pivot;
  }
  g.userData.legL = leg(-0.18); g.userData.legR = leg(0.18);
  g.userData.vel = new THREE.Vector3();   // organised movement: velocity, not teleport
  g.userData.runPhase = 0;
  const racket = new THREE.Group();
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.06, 8, 20), mat(0x222222, 0.4));
  const strings = new THREE.Mesh(new THREE.CircleGeometry(0.38, 20),
    new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, side: THREE.DoubleSide }));
  const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.7, 8), mat(0x8b5a2b, 0.6));
  handle.position.y = -0.7; racket.add(rim, strings, handle);
  racket.position.set(isP1 ? 0.65 : -0.65, 1.35, 0); g.add(racket);
  g.userData.racket = racket;
  g.position.set(0, 0, isP1 ? C.PLAYER_HOME_Z : -C.PLAYER_HOME_Z);
  if (!isP1) g.rotation.y = Math.PI;
  scene.add(g); return g;
}
const players = [makePlayer(0x22d3ee, true), makePlayer(0xf472b6, false)];

// Ball + trail
const ball = new THREE.Mesh(new THREE.SphereGeometry(C.BALL_RADIUS, 18, 14),
  new THREE.MeshStandardMaterial({ color: 0xd4f542, roughness: 0.55 }));
ball.castShadow = true; scene.add(ball);
const TRAIL_N = 22;
const trailGeo = new THREE.BufferGeometry();
trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL_N * 3), 3));
const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: 0xd4f542, transparent: true, opacity: 0.55 }));
scene.add(trail);
const trailPts = Array.from({ length: TRAIL_N }, () => new THREE.Vector3());

// Particles: one Points pool reused for bursts + dust (no per-hit allocation).
const P_MAX = 220;
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(P_MAX * 3), 3));
const particles = new THREE.Points(pGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.22, transparent: true, opacity: 0.95 }));
scene.add(particles);
const pData = Array.from({ length: P_MAX }, () => ({ life: 0, vel: new THREE.Vector3() }));
let pCursor = 0;
function burst(pos, color, n = 26, speed = 6) {
  particles.material.color.set(color);
  for (let i = 0; i < n; i++) {
    const d = pData[pCursor];
    d.life = rand(0.4, 0.9);
    d.vel.set(rand(-1, 1), rand(0.2, 1.4), rand(-1, 1)).normalize().multiplyScalar(rand(2, speed));
    pGeo.attributes.position.setXYZ(pCursor, pos.x, pos.y, pos.z);
    pCursor = (pCursor + 1) % P_MAX;
  }
  pGeo.attributes.position.needsUpdate = true;
}

// ------------------------------------------------------------ ball state
const ballState = {
  pos: new THREE.Vector3(0, 1, C.PLAYER_HOME_Z - 1),
  vel: new THREE.Vector3(),
  spin: 0,           // >0 topspin (dips + kicks forward), <0 slice (floats)
  inPlay: false,
};
function resetBallForServe() {
  const s = state.server;
  ballState.pos.set(0.6 * (s === 0 ? 1 : -1), 1.4, s === 0 ? C.PLAYER_HOME_Z - 1.2 : -C.PLAYER_HOME_Z + 1.2);
  ballState.vel.set(0, 0, 0); ballState.spin = 0; ballState.inPlay = false;
  state.bounces = 0; state.rally = 0; state.serveWait = true; state.phase = 'serve';
  updateScoreboard();
  if (state.mode === 'wall') {
    $('banner').textContent = '🧱 Hit the ball at the wall — swing your phone!';
    $('banner').classList.add('show');
    sendToPhone(0, { type: 'serve' });
    return;
  }
  $('banner').textContent = `Player ${s + 1} to serve — swing your phone!`;
  $('banner').classList.add('show');
  sendToPhone(s, { type: 'serve' });
}

// -------------------------------------------------- training (wall) logic
// In training there is no opponent and no points. The score is the
// rally: consecutive hits at the wall. Letting the ball bounce twice on
// your side ends the rally and the ball is served again.
function endWallRally(reason) {
  state.ballInPlay = false; ballState.inPlay = false;
  const hits = state.wallHits;
  if (hits > state.wallBest) {
    state.wallBest = hits;
    localStorage.setItem('pt-wall-best', String(hits));
    popup(`NEW BEST! ${hits} HITS!`, '🏆');
  } else {
    popup(reason === 'NET' ? 'INTO THE NET!' : 'BALL DROPPED!', `Rally: ${hits} hits · Best ${state.wallBest}`);
  }
  sfx.cheer();
  state.phase = 'pointEnd';
  updateScoreboard();
  setTimeout(() => { state.wallHits = 0; state.server = 0; resetBallForServe(); }, 2200);
}
// Velocity that hits a point ON the wall (y = 1.2..2.6 m, above the net,
// below the wall top) after time T. Unlike velocityTo() (which lands the
// ball at y=0), this keeps the ball in the air when it reaches the wall.
function velocityToWall(target, from, speed) {
  const dx = target.x - from.x, dy = target.y - from.y, dz = target.z - from.z;
  const dist = Math.hypot(dx, dz);
  const T = clamp(dist / speed, 0.5, 1.2);
  const vx = dx / T, vz = dz / T;
  const vy = (dy - 0.5 * C.GRAVITY * T * T) / T; // arrive at target.y at time T
  return new THREE.Vector3(vx, vy, vz);
}

// -------------------------------------------------------------- UI helpers
let popupTimer = null;
function popup(text, sub = '') {
  const el = $('popup'); el.textContent = text;
  el.classList.add('show');
  if (sub) { $('banner').textContent = sub; $('banner').classList.add('show'); }
  clearTimeout(popupTimer);
  popupTimer = setTimeout(() => { el.classList.remove('show'); $('banner').classList.remove('show'); }, 1400);
}
function scoreText() {
  if (state.matchLength === 'quick') return `${state.points[0]} – ${state.points[1]}`;
  if (state.points[0] >= 3 && state.points[1] >= 3) {
    if (state.points[0] === state.points[1]) return 'DEUCE';
    return state.points[0] > state.points[1] ? 'AD – 40' : '40 – AD';
  }
  return `${C.POINTS_LABELS[state.points[0]]} – ${C.POINTS_LABELS[state.points[1]]}`;
}
function updateScoreboard() {
  $('scoreboard').classList.remove('hidden');
  if (state.mode === 'wall') {
    $('sb-name1').textContent = '🧱 WALL TRAINING';
    $('sb-score1').textContent = state.wallHits;
    $('sb-name2').textContent = 'Best';
    $('sb-score2').textContent = state.wallBest;
    $('sb-games').textContent = 'Hits in a row';
    $('sb-rally').textContent = `Rally ${state.rally}`;
    return;
  }
  $('sb-score1').textContent = state.matchLength === 'quick' ? state.points[0] : C.POINTS_LABELS[Math.min(state.points[0], 3)];
  $('sb-score2').textContent = state.matchLength === 'quick' ? state.points[1] : C.POINTS_LABELS[Math.min(state.points[1], 3)];
  $('sb-games').textContent = state.matchLength === 'quick' ? scoreText() : `${state.games[0]} – ${state.games[1]}  ·  ${scoreText()}`;
  $('sb-rally').textContent = `Rally ${state.rally}` + (state.longestRally ? ` · Best ${state.longestRally}` : '');
}

// --------------------------------------------------------------- scoring
function awardPoint(winner, reason) {
  state.ballInPlay = false; ballState.inPlay = false;
  state.phase = 'pointEnd';
  if (state.rally > state.longestRally) {
    state.longestRally = state.rally;
    localStorage.setItem('pt-longest-rally', String(state.longestRally));
    $('best-rally').textContent = state.longestRally;
  }
  const loser = 1 - winner;
  if (reason === 'ACE') popup('ACE!', `Player ${winner + 1} takes the point`);
  else if (reason === 'OUT') popup('OUT!', `Player ${winner + 1} takes the point`);
  else if (reason === 'NET') popup('INTO THE NET!', `Player ${winner + 1} takes the point`);
  else popup(`POINT — PLAYER ${winner + 1}`, reason || '');
  if (state.rally >= 8) popup(`NICE RALLY x${state.rally}!`, `Point to Player ${winner + 1}`);
  sfx.cheer();
  // Match point slow-mo, then replay, then next serve / game over.
  const matchPoint = isMatchPoint(winner);
  if (matchPoint) { state.timeScale = 0.3; state.slowmoUntil = performance.now() + 1000; }

  state.points[winner]++;
  state.games[winner] += 0; // games only advance on a won game (below)
  let gameWon = false, matchWon = false;
  if (state.matchLength === 'quick') {
    matchWon = state.points[winner] >= C.QUICK_MODE_TARGET;
  } else {
    // Real tennis: win the game at 4 points with a 2-point margin.
    if (state.points[winner] >= 4 && state.points[winner] - state.points[loser] >= 2) {
      gameWon = true; state.games[winner]++;
      state.points = [0, 0];
      matchWon = state.games[winner] >= 1 && state.games[winner] - state.games[loser] >= 1; // 1 game = match (short format)
      // (First to 1 game keeps a Reels clip short; change the line above for best-of.)
    }
  }
  updateScoreboard(); sendScoreToPhones();
  startReplay();
  setTimeout(() => {
    if (matchWon) return endMatch(winner);
    state.server = 1 - state.server; // serve alternates every point
    resetBallForServe();
  }, gameWon ? 2600 : 2200);
}
function isMatchPoint(winner) {
  if (state.matchLength === 'quick') return state.points[winner] === C.QUICK_MODE_TARGET - 1;
  return state.points[winner] === 3 && state.points[1 - winner] <= 2;
}
function endMatch(winner) {
  state.phase = 'over';
  popup(`🏆 PLAYER ${winner + 1} WINS!`, `${state.games[0]} – ${state.games[1]}  ·  Press R to play again`);
  sfx.jingle(); sfx.cheer();
  sendToPhone(0, { type: 'game-over', winner }); sendToPhone(1, { type: 'game-over', winner });
  $('pause-title').textContent = `🏆 PLAYER ${winner + 1} WINS!`;
  $('pause-sub').textContent = 'Press R to restart';
  $('pause-overlay').classList.remove('hidden');
}

// ------------------------------------------------------------------ hits
// Aim: swing.aim in [-1, 1] (left/right). Power 0..1. Returns target point.
function targetFor(playerIndex, aim, power) {
  const dir = playerIndex === 0 ? -1 : 1; // P1 hits toward -z, P2 toward +z
  const depth = 4.5 + power * 4.5;         // harder = deeper
  return new THREE.Vector3(
    clamp(aim * (C.SINGLES_WIDTH / 2 - 0.4) + rand(-0.3, 0.3), -C.SINGLES_WIDTH / 2, C.SINGLES_WIDTH / 2),
    0, dir * depth);
}
// Velocity that lands on `target` after flight time T (projectile maths).
// BUG FIX (2026-12-05): the old version picked the shortest flat flight
// time, so the ball crossed the net at ~1.3 m — below net top + ball
// radius (1.42 m) — and EVERY serve died in the net, human or AI.
// Now the flight time is lengthened until the ball clears the net by
// NET_CLEARANCE_Y (1.85 m). A longer T also raises vy, so the arc is
// higher and the ball still lands exactly on target.
function velocityTo(target, from, speed) {
  const dx = target.x - from.x, dz = target.z - from.z;
  const dist = Math.hypot(dx, dz);
  let T = clamp(dist / speed, 0.55, 1.4);
  let vx = dx / T, vz = dz / T, vy = (0 - from.y - 0.5 * C.GRAVITY * T * T) / T;
  for (let i = 0; i < 6; i++) {
    vx = dx / T; vz = dz / T; vy = (0 - from.y - 0.5 * C.GRAVITY * T * T) / T; // land at y=0
    // Does the ball cross the net (z=0) on its way? If so, how high is it there?
    if (Math.sign(from.z) !== Math.sign(target.z) && vz !== 0) {
      const tn = (0 - from.z) / vz; // time to reach the net
      if (tn > 0 && tn < T) {
        const yNet = from.y + vy * tn + 0.5 * C.GRAVITY * tn * tn;
        if (yNet >= C.NET_CLEARANCE_Y) break; // clears with margin
        T = Math.min(T + 0.18, 1.6); // fly longer = higher arc, same target
        continue;
      }
    }
    break;
  }
  return new THREE.Vector3(vx, vy, vz);
}
function doHit(playerIndex, swing, quality) {
  const power = clamp(swing.power ?? 0.6, 0.15, 1);
  const aim = clamp(swing.aim ?? 0, -1, 1);
  const speed = clamp(C.BASE_HIT_SPEED + power * 14 + (quality === 'PERFECT' ? 5 : 0), C.MIN_HIT_SPEED, C.MAX_BALL_SPEED);
  if (state.mode === 'wall') {
    // Training: hit AT the wall, not at an opponent. Aim picks the spot
    // on the wall; the ball arrives there in the air, 1.3–2.4 m high.
    const wallTarget = new THREE.Vector3(
      clamp(aim * (C.WALL_WIDTH / 2 - 1.2) + rand(-0.4, 0.4), -C.WALL_WIDTH / 2 + 0.5, C.WALL_WIDTH / 2 - 0.5),
      rand(1.3, 2.4), C.WALL_Z + 0.2);
    ballState.vel.copy(velocityToWall(wallTarget, ballState.pos, speed));
  } else {
    const target = targetFor(playerIndex, aim, power);
    // AI / human error: a small chance the ball lands out (harder on Easy).
    const err = state.mode === 'ai' && playerIndex === 1 ? { easy: 0.22, medium: 0.12, hard: 0.06 }[state.difficulty] : 0.04;
    if (Math.random() < err) target.x = (C.SINGLES_WIDTH / 2 + rand(0.5, 1.6)) * (Math.random() < 0.5 ? -1 : 1);
    ballState.vel.copy(velocityTo(target, ballState.pos, speed));
  }
  ballState.spin = swing.direction === 'backhand' ? -0.6 : 0.8; // slice vs topspin
  ballState.inPlay = true; state.ballInPlay = true; state.lastHitter = playerIndex;
  state.bounces = 0; state.rally++;
  if (state.mode === 'wall') state.wallHits++;
  if (state.rally > 0) updateScoreboard();
  sfx.hit(power);
  burst(ballState.pos, 0xffffff, quality === 'PERFECT' ? 40 : 18, 5 + power * 6);
  if (power > 0.75 || quality === 'PERFECT') state.shake = Math.max(state.shake, quality === 'PERFECT' ? 0.55 : 0.35);
  if (quality === 'PERFECT') { popup('PERFECT!', ''); sfx.perfect(); state.timeScale = 0.35; state.slowmoUntil = performance.now() + 1000; }
  sendToPhone(playerIndex, { type: 'hit', power, quality });
  // Haptic + flash is done on the phone when it receives this 'hit'.
}
function onSwing(playerIndex, swing) {
  if (state.phase === 'paused' || state.phase === 'lobby' || state.phase === 'over' || state.phase === 'replay') return;
  // --- Serve -----------------------------------------------------------
  if (state.phase === 'serve' && state.serveWait) {
    if (playerIndex !== state.server) return; // only the server serves
    const power = clamp(swing.power ?? 0.6, 0.2, 1);
    if (state.mode === 'wall') {
      // Training serve: straight at the wall, in the air.
      const wallTarget = new THREE.Vector3(
        clamp((swing.aim ?? 0) * 3, -3, 3), rand(1.4, 2.2), C.WALL_Z + 0.2);
      ballState.vel.copy(velocityToWall(wallTarget, ballState.pos, C.BASE_HIT_SPEED + power * 10));
    } else {
      const target = targetFor(playerIndex, swing.aim ?? 0, power);
      target.z *= 0.85;
      // Serves must land in the service box (inside the service line).
      target.z = clamp(target.z, -C.SERVICE_LINE_Z + 0.4, C.SERVICE_LINE_Z - 0.4);
      ballState.vel.copy(velocityTo(target, ballState.pos, C.BASE_HIT_SPEED + power * 10));
    }
    ballState.spin = 0.4; ballState.inPlay = true; state.ballInPlay = true;
    state.lastHitter = playerIndex; state.serveWait = false; state.phase = 'rally'; state.bounces = 0;
    $('banner').classList.remove('show');
    sfx.hit(power); burst(ballState.pos, 0xffffff, 16, 5);
    sendToPhone(playerIndex, { type: 'hit', power, quality: 'SERVE' });
    return;
  }
  if (state.phase !== 'rally') return;
  if (playerIndex === state.lastHitter) return; // can't hit twice in a row
  // --- Timing: distance from the ideal contact point -------------------
  const p = players[playerIndex].position;
  const ideal = new THREE.Vector3(p.x, 1.1, p.z + (playerIndex === 0 ? -1.1 : 1.1));
  const dist = ballState.pos.distanceTo(ideal);
  const ballOnMySide = playerIndex === 0 ? ballState.pos.z > 0 : ballState.pos.z < 0;
  const inZone = dist < C.HIT_ZONE_RADIUS && ballState.pos.y < C.HIT_ZONE_HEIGHT;
  // Swing timestamp vs zone entry gives the ±250 ms window. If the ball
  // entered the zone <250 ms ago (or is in it now) the swing counts.
  const sinceZone = Date.now() - state.hitZoneEnterAt;
  if (!inZone && !(ballOnMySide && sinceZone < C.TIMING_WINDOW_MS && dist < C.HIT_ZONE_RADIUS + 0.8)) {
    // A wild swing while the ball is nowhere near: ignore it (practice swing),
    // unless the ball is on their side and close — then it is a real miss.
    if (ballOnMySide && dist < 4) popup('MISS!', '');
    return;
  }
  const quality = dist < C.PERFECT_DIST ? 'PERFECT' : dist < C.GOOD_DIST ? 'GOOD' : 'LATE';
  doHit(playerIndex, swing, quality);
}

// ------------------------------------------------------------------ AI
// AI "swings" by calling onSwing() after a reaction delay when the ball
// enters its zone. Difficulty = delay + error rate (see doHit).
function maybeAISwing(dt) {
  const ai = 1; // AI is always Player 2 in 1P mode (or fills an empty 2P slot)
  if (state.phase !== 'rally' || state.lastHitter === ai) return;
  const p = players[ai].position;
  const dist = ballState.pos.distanceTo(new THREE.Vector3(p.x, 1.1, p.z + 1.1));
  const delay = { easy: 0.45, medium: 0.28, hard: 0.14 }[state.difficulty];
  if (dist < C.HIT_ZONE_RADIUS && ballState.pos.y < C.HIT_ZONE_HEIGHT && ballState.pos.z < 0) {
    if (!state.aiTimer) state.aiTimer = setTimeout(() => {
      state.aiTimer = null;
      // Aim at the open court: away from P1's current x.
      const aim = players[0].position.x > 0 ? rand(-1, -0.3) : rand(0.3, 1);
      onSwing(ai, { power: rand(0.45, 0.9), aim, direction: Math.random() < 0.5 ? 'forehand' : 'backhand', timestamp: Date.now() });
    }, delay * 1000);
  }
}
function isAI(playerIndex) {
  if (state.demo) return true;
  if (state.mode === 'ai') return playerIndex === 1;
  // In 2P mode an unconnected slot is filled by AI so the game still works.
  return state.mode === '2p' && !state.playersConnected[playerIndex];
}

// --------------------------------------------------------------- physics
let lastBounceSide = 0;
function stepPhysics(dt) {
  if (!ballState.inPlay) return;
  const v = ballState.vel, p = ballState.pos;
  v.y += C.GRAVITY * dt;
  // Spin: topspin pulls the ball down / forward, slice floats it.
  v.y += ballState.spin * 1.2 * dt;
  p.addScaledVector(v, dt);
  // Net collision: crossing z=0 below net height.
  const prevZ = p.z - v.z * dt;
  if (Math.sign(prevZ) !== Math.sign(p.z) && p.z !== 0 && Math.abs(p.z) < 1 && p.y < C.NET_HEIGHT + C.BALL_RADIUS) {
    sfx.net(); burst(new THREE.Vector3(p.x, p.y, 0), 0xaaaaaa, 10, 3);
    v.z *= -0.15; v.x *= 0.5; v.y = Math.min(v.y, 0.5); // ball dies on the net
    if (state.lastHitter >= 0 && state.bounces === 0) {
      if (state.mode === 'wall') { endWallRally('NET'); return; }
      awardPoint(1 - state.lastHitter, 'NET');
    }
    return;
  }
  // Training wall: the ball hits the wall and comes back at the player.
  // The return is aimed to land on the player's side near where they
  // stand (with a little spread), so the rally stays playable. The ball
  // is then "free" (lastHitter = -1) so the player can hit it again.
  if (state.mode === 'wall' && prevZ > C.WALL_Z && p.z <= C.WALL_Z + C.BALL_RADIUS && v.z < 0 && p.y < C.WALL_HEIGHT) {
    p.z = C.WALL_Z + C.BALL_RADIUS;
    const px = players[0].position.x;
    const retTarget = new THREE.Vector3(
      clamp(px + rand(-2.5, 2.5), -C.SINGLES_WIDTH / 2 + 0.5, C.SINGLES_WIDTH / 2 - 0.5),
      0, rand(5.5, 9.5));
    const retSpeed = clamp(v.length() * 0.9, C.MIN_HIT_SPEED, 26);
    v.copy(velocityTo(retTarget, p, retSpeed));
    ballState.spin = 0.3;
    state.lastHitter = -1; state.bounces = 0;
    sfx.bounce(); burst(new THREE.Vector3(p.x, p.y, C.WALL_Z + 0.3), 0xfde047, 14, 4);
    return;
  }
  // Bounce.
  if (p.y <= C.BALL_RADIUS && v.y < 0) {
    p.y = C.BALL_RADIUS;
    v.y = -v.y * C.BOUNCE_RESTORE;
    v.x *= (1 + ballState.spin * 0.08); v.z *= (1 + ballState.spin * 0.08);
    sfx.bounce(); burst(new THREE.Vector3(p.x, 0.1, p.z), 0xd9c9a3, 8, 2.5);
    state.bounces++;
    if (state.mode === 'wall') {
      // Training: first bounce on your side is fine — play it. Second
      // bounce means you let it drop: rally over, serve again.
      if (state.bounces === 2) { endWallRally('DROP'); return; }
      if (Math.abs(v.y) < 1.2) { v.y = 0; }
      return;
    }
    const side = p.z > 0 ? 0 : 1; // which half did it land in
    lastBounceSide = side;
    const inCourt = Math.abs(p.x) <= C.SINGLES_WIDTH / 2 && Math.abs(p.z) <= C.COURT_LENGTH / 2;
    if (state.bounces === 1) {
      // First bounce decides in/out — but only if it is on the receiver's side.
      const hitterSide = state.lastHitter === 0 ? 0 : 1;
      if (side === hitterSide) { awardPoint(1 - state.lastHitter, 'OUT'); return; } // hit into own half
      if (!inCourt) { awardPoint(1 - state.lastHitter, 'OUT'); return; }
      if (state.lastHitter === state.server && state.rally === 0 && state.bounces === 1) {
        // Serve must land in the service box; simplified: any in-court bounce counts.
      }
    }
    if (state.bounces === 2) { awardPoint(state.lastHitter, ''); return; } // receiver let it bounce twice
    if (Math.abs(v.y) < 1.2) { v.y = 0; } // settle rolling
  }
  // Ball flew out of the arena without bouncing (smashed long) — safety net.
  if (Math.abs(p.x) > 30 || Math.abs(p.z) > 30 || p.y < -1) {
    if (state.mode === 'wall') { endWallRally('DROP'); return; }
    awardPoint(1 - (state.lastHitter >= 0 ? state.lastHitter : 0), 'OUT');
  }
}

// ------------------------------------------------------------ movement
// ORGANISED MOVEMENT (2026-12-05, training): the player no longer
// teleports toward the ball. Movement is velocity-based — the character
// accelerates into a run, decelerates to a smooth stop, leans into the
// run, and the legs actually swing while running. In training the player
// stays in an organised baseline zone (mostly sideways shuffles, little
// forward/back), always facing the wall.
// Inputs, in priority order:
//   1. WEBCAM body tracking (new): the PC camera watches the player —
//      move left/right in real life and the character follows (see
//      startCameraTracking below). No phone needed for movement.
//   2. Phone joystick / real steps (mx/mz + 'move' events, v2).
//   3. Keyboard arrows on the PC (exact, also for testing).
//   4. Weak auto-assist toward the ball when the player gives no input.
function onStepMove(playerIndex, m) {
  if (state.phase === 'paused' || state.phase === 'lobby' || state.phase === 'over') return;
  if (typeof playerIndex !== 'number' || !players[playerIndex]) return;
  const p = players[playerIndex];
  const dx = (m.dx || 0) * (playerIndex === 0 ? 1 : -1); // P2's right is world -x
  const dz = (m.dz || 0) * (playerIndex === 0 ? -1 : 1); // forward = -z for P1, +z for P2
  p.position.x = clamp(p.position.x + dx, -C.SINGLES_WIDTH / 2, C.SINGLES_WIDTH / 2);
  p.position.z = clamp(p.position.z + dz,
    playerIndex === 0 ? 1.5 : -C.PLAYER_HOME_Z - 1, playerIndex === 0 ? C.PLAYER_HOME_Z + 1 : -1.5);
}
function movePlayers(dt) {
  players.forEach((pl, i) => {
    // Training: no opponent — hide P2 entirely.
    if (state.mode === 'wall' && i === 1) { pl.visible = false; return; }
    pl.visible = true;
    const u = pl.userData;
    const home = new THREE.Vector3(0, 0, i === 0 ? C.PLAYER_HOME_Z : -C.PLAYER_HOME_Z);
    let target = home.clone();
    const ballComing = ballState.inPlay && ((i === 0 && ballState.vel.z > 0) || (i === 1 && ballState.vel.z < 0));
    const ballOnMySide = (i === 0 && ballState.pos.z > 0) || (i === 1 && ballState.pos.z < 0);
    if (ballState.inPlay && (ballComing || ballOnMySide)) {
      target.set(clamp(ballState.pos.x, -C.SINGLES_WIDTH / 2, C.SINGLES_WIDTH / 2), 0,
        clamp(ballState.pos.z + (i === 0 ? 1.1 : -1.1), i === 0 ? 2 : -C.PLAYER_HOME_Z - 1, i === 0 ? C.PLAYER_HOME_Z + 1 : -2));
    }
    // --- Desired velocity from the inputs ------------------------------
    let dv = new THREE.Vector3();
    const s = state.sensor[i];
    const phoneConnected = state.playersConnected[i] && s && s._t && Date.now() - s._t < 600;
    const phoneMode = state.movementMode === 'phone' && phoneConnected && !isAI(i) && !state.demo;
    // 1) Webcam body tracking — the player IS the controller.
    if (i === 0 && state.camMove.active && Date.now() - state.camMove.lastSeen < 800) {
      const tx = clamp(state.camMove.x * (C.SINGLES_WIDTH / 2 - 0.5), -C.SINGLES_WIDTH / 2, C.SINGLES_WIDTH / 2);
      const tz = clamp(8.5 + state.camMove.z * 2.5, C.TRAINING_ZONE_Z_MIN, C.TRAINING_ZONE_Z_MAX);
      // Fast approach (gain 6, not 2.2): the old gain made the character
      // crawl toward the target long after the player had moved. Snap to
      // a stop inside 15 cm so it never creeps forever.
      const gx = Math.abs(tx - pl.position.x) < 0.15 ? 0 : clamp((tx - pl.position.x) * 6, -C.PLAYER_MAX_SPEED, C.PLAYER_MAX_SPEED);
      const gz = Math.abs(tz - pl.position.z) < 0.15 ? 0 : clamp((tz - pl.position.z) * 6, -C.PLAYER_MAX_SPEED * C.TRAINING_FWD_SPEED, C.PLAYER_MAX_SPEED * C.TRAINING_FWD_SPEED);
      dv.set(gx, 0, gz);
    } else if (phoneMode) {
      // 2) Phone joystick (mx/mz) — exact steering, no drift.
      const mx = clamp(s.mx || 0, -1, 1), mz = clamp(s.mz || 0, -1, 1);
      if (Math.abs(mx) > C.MOVE_DEADZONE || Math.abs(mz) > C.MOVE_DEADZONE) {
        dv.x = mx * (i === 0 ? 1 : -1) * C.PLAYER_MAX_SPEED;
        dv.z = mz * (i === 0 ? -1 : 1) * C.PLAYER_MAX_SPEED;
      }
    }
    // 3) Keyboard arrows on the PC (exact control, also for testing).
    if (i === 0) {
      const kx = (state.keys['ArrowRight'] ? 1 : 0) - (state.keys['ArrowLeft'] ? 1 : 0);
      const kz = (state.keys['ArrowDown'] ? 1 : 0) - (state.keys['ArrowUp'] ? 1 : 0);
      if (kx || kz) { dv.x = kx * C.PLAYER_MAX_SPEED; dv.z = kz * C.PLAYER_MAX_SPEED * C.TRAINING_FWD_SPEED; }
    }
    // 4) Weak auto-assist toward the ball when the player gives no input.
    if (dv.lengthSq() === 0 && ballState.inPlay && (ballComing || ballOnMySide)) {
      const d = target.clone().sub(pl.position); d.y = 0;
      if (d.length() > 0.5) dv.addScaledVector(d.normalize(), C.PLAYER_MAX_SPEED * 0.35);
    }
    // Training zone: organised — sideways is the game, forward/back is
    // small, and the player never wanders past the baseline or the net.
    if (state.mode === 'wall' && i === 0) dv.z *= C.TRAINING_FWD_SPEED;
    // --- Velocity smoothing: accelerate into the run, decelerate out ---
    const diff = dv.clone().sub(u.vel);
    const maxDelta = (dv.lengthSq() > 0.01 ? C.PLAYER_ACCEL : C.PLAYER_DECEL) * dt;
    if (diff.length() > maxDelta) diff.setLength(maxDelta);
    u.vel.add(diff);
    pl.position.addScaledVector(u.vel, dt);
    if (state.mode === 'wall' && i === 0) {
      pl.position.x = clamp(pl.position.x, -C.SINGLES_WIDTH / 2, C.SINGLES_WIDTH / 2);
      pl.position.z = clamp(pl.position.z, C.TRAINING_ZONE_Z_MIN, C.TRAINING_ZONE_Z_MAX);
    } else {
      pl.position.x = clamp(pl.position.x, -C.SINGLES_WIDTH / 2 - 0.5, C.SINGLES_WIDTH / 2 + 0.5);
      pl.position.z = clamp(pl.position.z, i === 0 ? 1 : -C.PLAYER_HOME_Z - 1, i === 0 ? C.PLAYER_HOME_Z + 1 : -1);
    }
    // --- Run animation: legs swing while running, settle when stopped --
    const speed = u.vel.length();
    const speedF = clamp(speed / C.PLAYER_MAX_SPEED, 0, 1);
    if (speed > 0.5) {
      u.runPhase += dt * speed * 1.7;
      const swing = Math.sin(u.runPhase) * 0.7 * speedF;
      u.legL.rotation.x = swing; u.legR.rotation.x = -swing;
      pl.position.y = Math.abs(Math.sin(u.runPhase)) * 0.07 * speedF;
      pl.rotation.z = -clamp(u.vel.x / C.PLAYER_MAX_SPEED, -1, 1) * 0.12; // lean into the run
    } else {
      u.legL.rotation.x *= 0.8; u.legR.rotation.x *= 0.8;
      pl.rotation.z *= 0.8;
      pl.position.y = Math.abs(Math.sin(performance.now() / 500 + i * 2)) * 0.03; // idle bob
    }
    // Face the net / wall, and tilt the racket from the phone sensor.
    pl.rotation.y = i === 0 ? 0 : Math.PI;
    if (s && typeof s.ry === 'number') {
      pl.userData.racket.rotation.z = clamp(-s.ry / 45, -0.9, 0.9);
      pl.userData.racket.rotation.x = clamp((s.rx || 0) / 60, -0.6, 0.6);
    }
  });
  // Track when the ball enters the receiver's hit zone (for the timing window).
  const receiver = state.mode === 'wall' ? 0 : (state.lastHitter < 0 ? 0 : 1 - state.lastHitter);
  if (state.phase === 'rally' && (state.lastHitter >= 0 || state.mode === 'wall')) {
    const p = players[receiver].position;
    const d = ballState.pos.distanceTo(new THREE.Vector3(p.x, 1.1, p.z + (receiver === 0 ? -1.1 : 1.1)));
    if (d < C.HIT_ZONE_RADIUS && !state._inZone) { state.hitZoneEnterAt = Date.now(); state._inZone = true; }
    if (d >= C.HIT_ZONE_RADIUS) state._inZone = false;
  }
}

// ------------------------------------------- webcam body tracking (new)
// REAL MOVEMENT, method #4 (2026-12-05): the PC's own camera watches
// the player with MediaPipe Pose (on-device, nothing is uploaded).
// Stand in front of the PC, move left/right in real life, and your
// character moves left/right in the game; step toward/away from the PC
// and they step toward/away from the wall. This is the most direct
// "real movement" there is — no phone, no tilt, no dead reckoning.
// If the camera is denied or unavailable, joystick / steps / keyboard
// keep working exactly as before.
let camVideo = null, poseLandmarker = null;
async function startCameraTracking() {
  const btn = $('cam-btn');
  try {
    btn.textContent = '📷 Starting camera…'; btn.disabled = true;
    const { FilesetResolver, PoseLandmarker } = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
    const vision = await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
    poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
        delegate: 'GPU',
      },
      runningMode: 'VIDEO', numPoses: 1, minPoseDetectionConfidence: 0.5, minTrackingConfidence: 0.5,
    });
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 }, audio: false });
    if (!camVideo) {
      camVideo = document.createElement('video');
      camVideo.muted = true; camVideo.playsInline = true;
      camVideo.style.cssText = 'position:fixed;right:12px;top:12px;width:160px;border-radius:10px;z-index:16;transform:scaleX(-1);border:2px solid #22d3ee';
      document.body.appendChild(camVideo);
    }
    camVideo.srcObject = stream; await camVideo.play();
    state.camMove.calib = null;
    $('cam-status').textContent = '📷 Camera on — stand in frame, move left / right!';
    btn.textContent = '📷 Camera movement ON';
    let lastVideoTime = -1;
    const loop = () => {
      if (!poseLandmarker || camVideo.readyState < 2) { requestAnimationFrame(loop); return; }
      // Don't detect the same video frame twice: at 60 fps rAF the camera
      // only delivers ~30 new frames/s, and re-detecting a stale frame
      // just adds lag. This was a big part of the delay.
      if (camVideo.currentTime === lastVideoTime) { requestAnimationFrame(loop); return; }
      lastVideoTime = camVideo.currentTime;
      const res = poseLandmarker.detectForVideo(camVideo, performance.now());
      const lm = res.landmarks && res.landmarks[0];
      if (lm) {
        const cx = (lm[11].x + lm[12].x + lm[23].x + lm[24].x) / 4; // shoulders + hips centre
        const torsoW = Math.max(Math.abs(lm[11].x - lm[12].x), 0.05); // shoulder width — closer = wider
        if (state.camMove.calib == null) state.camMove.calib = { cx, torsoW };
        // DIRECTION (fixed 2026-12-06): the player faces the wall (-z),
        // so their right hand is court +x. In the raw camera frame the
        // player moving right makes cx SMALLER, so x = (calib - cx):
        // right -> positive -> court +x. The old sign was backwards —
        // moving right moved the character left.
        state.camMove.x = clamp((state.camMove.calib.cx - cx) / state.camMove.calib.torsoW, -1, 1);
        state.camMove.z = clamp((torsoW - state.camMove.calib.torsoW) / state.camMove.calib.torsoW, -1, 1);
        state.camMove.active = true; state.camMove.lastSeen = Date.now();
      } else if (Date.now() - state.camMove.lastSeen > 1000) state.camMove.active = false;
      requestAnimationFrame(loop);
    };
    loop();
  } catch (err) {
    btn.disabled = false; btn.textContent = '📷 Camera movement';
    $('cam-status').textContent = 'Camera unavailable — joystick / steps still work.';
  }
}

// ---------------------------------------------------------------- replay
function startReplay() {
  if (state.recording.length < 10) return;
  state.replayFrames = state.recording.slice(-120); // last ~2 s at 60 fps — finishes before the next serve (2.2 s)
  state.recording = [];
  state.phase = 'replay';
  $('banner').textContent = '↩ INSTANT REPLAY'; $('banner').classList.add('show');
}
function playReplay() {
  const f = state.replayFrames.shift();
  if (!f) { state.phase = 'pointEnd'; $('banner').classList.remove('show'); return; }
  ball.position.copy(f.ball);
  players[0].position.copy(f.p0); players[1].position.copy(f.p1);
  camera.position.set(14, 4, 0); camera.lookAt(0, 1, 0); // side camera
}

// ------------------------------------------------------------------ loop
let lastT = performance.now(), acc = 0;
function animate(now) {
  requestAnimationFrame(animate);
  const rawDt = Math.min((now - lastT) / 1000, 0.1); lastT = now;
  if (performance.now() > state.slowmoUntil) state.timeScale = 1;
  const dt = rawDt * state.timeScale;

  if (state.phase === 'replay') { playReplay(); }
  else if (state.phase !== 'paused' && state.phase !== 'lobby' && state.phase !== 'over') {
    movePlayers(dt);
    // Fixed timestep physics.
    acc += dt;
    while (acc >= C.FIXED_DT) { stepPhysics(C.FIXED_DT); acc -= C.FIXED_DT; if (state.phase !== 'rally' && state.phase !== 'serve') break; }
    if (state.phase === 'rally' && state.mode !== 'wall') { if (isAI(1)) maybeAISwing(dt); if (state.demo && isAI(0)) maybeAISwingP0(dt); }
    if (state.phase === 'serve' && state.mode !== 'wall' && isAI(state.server)) {
      if (!state._serveAi) state._serveAi = setTimeout(() => { state._serveAi = null; onSwing(state.server, { power: 0.7, aim: 0, direction: 'forehand', timestamp: Date.now() }); }, 900);
    }
    // Record for replay (ball + both players, 60 fps).
    if (state.phase === 'rally' || state.phase === 'serve') {
      state.recording.push({ ball: ballState.pos.clone(), p0: players[0].position.clone(), p1: players[1].position.clone() });
      if (state.recording.length > 360) state.recording.shift();
    }
  }
  // Ball mesh + trail follow the simulated ball (even in replay).
  ball.position.copy(ballState.pos);
  trailPts.pop(); trailPts.unshift(ballState.pos.clone());
  trailPts.forEach((pt, i) => trailGeo.attributes.position.setXYZ(i, pt.x, pt.y, pt.z));
  trailGeo.attributes.position.needsUpdate = true;
  // Particles.
  pData.forEach((d, i) => {
    if (d.life <= 0) return;
    d.life -= rawDt;
    const pos = pGeo.attributes.position;
    pos.setXYZ(i, pos.getX(i) + d.vel.x * rawDt, Math.max(0.05, pos.getY(i) + d.vel.y * rawDt), pos.getZ(i) + d.vel.z * rawDt);
    d.vel.y -= 6 * rawDt;
  });
  pGeo.attributes.position.needsUpdate = true;
  // Camera: gentle drift + shake on big hits. In replay the side camera wins.
  if (state.phase !== 'replay') {
    const t = now / 1000;
    camera.position.set(
      CAM_HOME.x + Math.sin(t * 0.25) * 0.6 + (state.shake ? rand(-1, 1) * state.shake : 0),
      CAM_HOME.y + Math.sin(t * 0.4) * 0.25 + (state.shake ? rand(-1, 1) * state.shake : 0),
      CAM_HOME.z + (state.shake ? rand(-1, 1) * state.shake * 0.5 : 0));
    camera.lookAt(ballState.pos.x * 0.25, 1, -2 + ballState.pos.z * 0.08);
    state.shake = Math.max(0, state.shake - rawDt * 1.4);
  }
  // Debug overlay.
  if (!$('debug').classList.contains('hidden')) {
    $('debug').textContent =
      `phase ${state.phase} · ball ${ballState.pos.x.toFixed(1)},${ballState.pos.y.toFixed(1)},${ballState.pos.z.toFixed(1)}\n` +
      `vel ${ballState.vel.length().toFixed(1)} m/s · rally ${state.rally} · bounces ${state.bounces}\n` +
      `ping ${state.pingMs ?? '—'} ms · P1 ${state.playersConnected[0] ? '📱' : '—'} P2 ${state.playersConnected[1] ? '📱' : '—'} · ${Math.round(1 / Math.max(rawDt, 0.001))} fps`;
  }
  renderer.render(scene, camera);
}
// Demo mode: P0 is also AI (used when no phone is handy).
function maybeAISwingP0(dt) {
  const ai = 0;
  if (state.phase !== 'rally' || state.lastHitter === ai) return;
  const p = players[ai].position;
  const dist = ballState.pos.distanceTo(new THREE.Vector3(p.x, 1.1, p.z - 1.1));
  if (dist < C.HIT_ZONE_RADIUS && ballState.pos.y < C.HIT_ZONE_HEIGHT && ballState.pos.z > 0 && !state._ai0) {
    state._ai0 = setTimeout(() => { state._ai0 = null; onSwing(ai, { power: rand(0.5, 0.85), aim: rand(-0.8, 0.8), direction: 'forehand', timestamp: Date.now() }); }, 260);
  }
}
requestAnimationFrame(animate);
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ------------------------------------------------------------- controls
function startMatch(demo = false) {
  state.demo = demo;
  // For now the game is TRAINING ONLY (2026-12-05): solo vs the wall.
  // 2P / AI modes are still in the code but not offered in the lobby.
  state.mode = 'wall';
  state.server = 0; state.rally = 0;
  state.wallHits = 0;
  state.movementMode = ($('movement') && $('movement').value) || 'phone';
  state.points = [0, 0]; state.games = [0, 0];
  wall.visible = true;            // the training wall appears
  players[1].visible = false;     // no opponent in training
  players[0].position.set(0, 0, C.PLAYER_HOME_Z);
  players[0].userData.vel.set(0, 0, 0);
  $('lobby').classList.add('hidden');
  $('pause-overlay').classList.add('hidden');
  ac(); // unlock audio on the user gesture
  resetBallForServe();
  updateScoreboard();
}
$('start-btn').addEventListener('click', () => startMatch(false));
$('cam-btn').addEventListener('click', startCameraTracking);
$('mute-btn').addEventListener('click', toggleMute);
function toggleMute() { state.muted = !state.muted; $('mute-btn').textContent = state.muted ? '🔇' : '🔊'; }
function pauseGame(force = false) {
  if (state.phase === 'paused') { state.phase = state.prevPhase; $('pause-overlay').classList.add('hidden'); return; }
  if (['rally', 'serve', 'pointEnd'].includes(state.phase) || force) {
    state.prevPhase = state.phase; state.phase = 'paused';
    $('pause-title').textContent = 'PAUSED'; $('pause-sub').textContent = 'Press P to resume';
    $('pause-overlay').classList.remove('hidden');
  }
}
addEventListener('keydown', (e) => {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) { state.keys[e.key] = true; e.preventDefault(); }
  if (e.key === 'p' || e.key === 'P') pauseGame();
  if (e.key === 'f' || e.key === 'F') document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {});
  if (e.key === 'r' || e.key === 'R') { $('pause-overlay').classList.add('hidden'); $('lobby').classList.remove('hidden'); state.phase = 'lobby'; wall.visible = false; players[1].visible = true; }
  if (e.key === 'h' || e.key === 'H') document.body.classList.toggle('clean');
  if (e.key === 'd' || e.key === 'D') $('debug').classList.toggle('hidden');
  if (e.key === 'm' || e.key === 'M') toggleMute();
});
addEventListener('keyup', (e) => { if (e.key in state.keys) state.keys[e.key] = false; });
updateScoreboard();
