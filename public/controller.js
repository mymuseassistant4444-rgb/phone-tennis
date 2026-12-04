// controller.js — phone racket client. Vanilla JS, no frameworks.
// Jobs: (1) join a room, (2) read motion sensors at ~60 Hz,
// (3) detect swings ON THE PHONE (low latency), (4) vibrate/flash on hit.
// ------------------------------------------------------------------
const C = window.PHONE_TENNIS;
const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const params = new URLSearchParams(location.search);
const roomCode = (params.get('room') || '').toUpperCase();
$('room-code').textContent = roomCode || '????';
if (!roomCode) $('join-error').textContent = 'No room code in the link — scan the QR on the PC again.';

let ws = null, playerIndex = -1, playerColor = '#22d3ee';
let clientId = localStorage.getItem('pt-client-id');
if (!clientId) { clientId = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('pt-client-id', clientId); }
let lastPingSent = 0, pingMs = null;
let wakeLock = null;

// --- Tuning (also in the UI) ----------------------------------------------
let threshold = parseFloat(localStorage.getItem('pt-threshold') || C.SWING_THRESHOLD);
let handedness = localStorage.getItem('pt-handedness') || 'right';
$('sensitivity').value = threshold; $('sens-val').textContent = threshold;
$('handedness').value = handedness;
$('sensitivity').addEventListener('input', (e) => { threshold = +e.target.value; $('sens-val').textContent = threshold; localStorage.setItem('pt-threshold', threshold); });
$('handedness').addEventListener('change', (e) => { handedness = e.target.value; localStorage.setItem('pt-handedness', handedness); });

// --- Movement mode: how your real body moves your player -----------------
// v2 (2026-12-05): NO tilt steering — Yousef is right, tilt is not
// accurate enough. Two accurate methods instead:
//   1. REAL STEPS: every real step moves your player in the direction
//      you actually stepped. Direction comes from the step's own
//      acceleration vector (rotated into your left/right + forward/back),
//      not from how the phone is tilted.
//   2. VIRTUAL JOYSTICK: drag on the phone screen — exact, no drift.
// 'off': the game moves your player for you (old behaviour).
let moveMode = localStorage.getItem('pt-move-mode') || 'phone';
const moveModeEl = $('move-mode');
if (moveModeEl) {
  moveModeEl.value = moveMode;
  moveModeEl.addEventListener('change', (e) => { moveMode = e.target.value; localStorage.setItem('pt-move-mode', moveMode); });
}

// --- Virtual joystick (exact steering, no sensor drift) -------------------
// Drag anywhere in the joystick zone: up = run toward the net,
// down = back to the baseline, left/right = sideways. The knob follows
// your finger; release and the player stops.
let joyX = 0, joyZ = 0;
const joyZone = $('joystick-zone'), joyKnob = $('joystick-knob');
function joySet(e) {
  if (!joyZone) return;
  const r = joyZone.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  let dx = (e.clientX - cx) / (r.width / 2), dy = (e.clientY - cy) / (r.height / 2);
  const len = Math.hypot(dx, dy);
  if (len > 1) { dx /= len; dy /= len; }
  joyX = dx; joyZ = -dy; // screen-up = forward
  if (joyKnob) joyKnob.style.transform = `translate(${dx * 34}px, ${dy * 34}px)`;
}
function joyEnd() { joyX = 0; joyZ = 0; if (joyKnob) joyKnob.style.transform = 'translate(0,0)'; }
if (joyZone) {
  joyZone.addEventListener('pointerdown', (e) => { joyZone.setPointerCapture(e.pointerId); joySet(e); });
  joyZone.addEventListener('pointermove', (e) => { if (e.buttons) joySet(e); });
  joyZone.addEventListener('pointerup', joyEnd);
  joyZone.addEventListener('pointercancel', joyEnd);
}

// --- Calibration -----------------------------------------------------------
// Neutral orientation: the phone's rotation when held like a racket.
// Aim is measured relative to this, so a player can hold the phone
// any way that feels natural.
let neutral = { beta: 0, gamma: 0, alpha: 0 };
let calibrated = false;
function calibrate() {
  if (lastOrientation) {
    neutral = { ...lastOrientation };
    calibrated = true;
    $('big-state').textContent = '✅ Calibrated — swing to hit!';
    setTimeout(() => { if (state === 'ready') $('big-state').textContent = 'Ready — swing!'; }, 2000);
  } else {
    $('big-state').textContent = 'Move the phone a little, then tap Calibrate';
  }
}
$('calibrate-btn').addEventListener('click', calibrate);
$('recalibrate').addEventListener('click', calibrate); // corner tap = recalibrate any time
let state = 'join'; // join | ready

// --- Wake lock (screen never sleeps mid-match) -----------------------------
async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* unsupported — ignore */ }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && state === 'ready') requestWakeLock(); });

// --- WebSocket -------------------------------------------------------------
function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}`);
  ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'join-controller', room: roomCode, playerIndex: playerIndex >= 0 ? playerIndex : undefined, clientId })));
  ws.addEventListener('message', (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === 'joined') {
      playerIndex = m.playerIndex; playerColor = m.color;
      $('join-screen').classList.add('hidden');
      $('racket-screen').classList.remove('hidden');
      $('player-badge').textContent = `PLAYER ${playerIndex + 1}`;
      $('player-badge').style.background = playerColor;
      $('player-badge').style.color = '#06202a';
      state = 'ready';
      document.body.style.background = playerIndex === 0 ? '#0b1020' : '#160b16';
    }
    if (m.type === 'error') $('join-error').textContent = m.message;
    if (m.type === 'hit') onHitFeedback(m);
    if (m.type === 'score') $('score').textContent = m.score || '0 – 0';
    if (m.type === 'serve' && m.playerIndex === playerIndex) $('big-state').textContent = '🎾 YOUR SERVE — swing up!';
    if (m.type === 'game-over') $('big-state').textContent = m.winner === playerIndex ? '🏆 YOU WIN!' : 'Game over — good rally!';
    if (m.type === 'pong') { pingMs = Date.now() - m.t; updateStatus(); }
    if (m.type === 'room-status') updateStatus();
  });
  ws.addEventListener('close', () => {
    $('status').textContent = '● Reconnecting…';
    // Auto-reconnect: the server keeps the slot for 30 s (same clientId).
    setTimeout(() => { if (state === 'ready') connect(); }, 1500);
  });
}
function updateStatus() {
  $('status').textContent = `● Connected · ${pingMs == null ? '—' : pingMs + ' ms'} · P${playerIndex + 1}`;
}
setInterval(() => { if (ws && ws.readyState === 1) { lastPingSent = Date.now(); ws.send(JSON.stringify({ type: 'ping', t: lastPingSent })); } }, C.PING_INTERVAL_MS);

// --- Hit feedback: vibrate (Android) + flash in the player's colour -------
function onHitFeedback(m) {
  try { if (navigator.vibrate) navigator.vibrate(m.quality === 'PERFECT' ? [60, 40, 80] : 70); } catch {}
  const f = $('flash');
  f.style.background = playerColor;
  f.classList.remove('off'); f.classList.add('on');
  setTimeout(() => { f.classList.remove('on'); f.classList.add('off'); }, 90);
  $('big-state').textContent = m.quality === 'PERFECT' ? '🔥 PERFECT!' : m.quality === 'SERVE' ? '🎾 Served!' : '💥 Hit!';
  setTimeout(() => { if (state === 'ready') $('big-state').textContent = 'Ready — swing!'; }, 900);
}

// --- Motion: low-pass gravity removal + swing detection --------------------
// accelerationIncludingGravity = gravity (~9.8) + linear motion.
// A low-pass filter estimates gravity; subtracting it leaves the swing.
//   gravity += alpha * (raw - gravity);  linear = raw - gravity
// A swing is: |linear| crosses `threshold`, then peaks, then falls.
// We send ONE event at the peak (max power), with a 300 ms cooldown.
let gravity = { x: 0, y: 0, z: 0 }, gravityInit = false;
let lastOrientation = null, lastRotationRate = { alpha: 0, beta: 0, gamma: 0 };
let swingState = 'idle';          // idle | rising
let peakMag = 0, peakTime = 0, lastSwingAt = 0;
let lastSentSensor = null, lastSensorAt = 0;
let lastStepAt = 0, moveX = 0, moveZ = 0; // current tilt-steering input
function deadzone(v) {
  const d = C.MOVE_DEADZONE;
  if (Math.abs(v) < d) return 0;
  return clamp((Math.abs(v) - d) / (1 - d), 0, 1) * Math.sign(v);
}

function handleMotion(e) {
  const a = e.accelerationIncludingGravity;
  if (!a || a.x == null) return;
  if (e.rotationRate) lastRotationRate = e.rotationRate;
  if (!gravityInit) { gravity = { x: a.x, y: a.y, z: a.z }; gravityInit = true; return; }
  const al = C.LOWPASS_ALPHA;
  gravity.x += al * (a.x - gravity.x); gravity.y += al * (a.y - gravity.y); gravity.z += al * (a.z - gravity.z);
  const lx = a.x - gravity.x, ly = a.y - gravity.y, lz = a.z - gravity.z;
  const mag = Math.hypot(lx, ly, lz);
  const now = Date.now();

  // UI meter (cheap, every frame is fine — it's local).
  $('swing-fill').style.width = clamp(mag / C.SWING_POWER_MAX * 100, 0, 100) + '%';
  $('motion-debug').textContent = `acc ${mag.toFixed(1)} m/s² · rot ${Math.hypot(lastRotationRate.alpha, lastRotationRate.beta, lastRotationRate.gamma).toFixed(0)} °/s`;

  // --- Swing state machine ---
  if (swingState === 'idle') {
    if (mag > threshold && now - lastSwingAt > C.SWING_COOLDOWN_MS) { swingState = 'rising'; peakMag = mag; peakTime = now; }
  } else {
    if (mag > peakMag) { peakMag = mag; peakTime = now; }
    // Peak passed: magnitude fell 25% from the peak, or 180 ms elapsed.
    if (mag < peakMag * 0.75 || now - peakTime > 180) {
      sendSwing(peakMag, peakTime);
      swingState = 'idle'; lastSwingAt = now;
    }
  }

  // --- Real movement v2: steps (direction from the step itself) ---------
  // NO tilt steering: leaning is posture, not movement, and it drifts.
  // A real step makes a sharp acceleration pulse. The pulse's direction
  // IS the step direction: the phone is held screen-toward-you, so the
  // phone's x-axis points to your left and its z-axis points toward you.
  //   step right   -> phone accel x is negative  -> world right  (+dx)
  //   step forward -> phone accel z is negative  -> forward      (+dz)
  // So local (right, forward) = (-lx, -lz), normalised. If the pulse is
  // mostly vertical (a step in place), it counts as a step forward.
  // Joystick (joyX/joyZ) is the exact steering input sent in the sensor
  // frame below; steps are discrete nudges sent as 'move' events.
  if (moveMode === 'phone') {
    moveX = joyX; moveZ = joyZ;
    if (mag > C.STEP_THRESHOLD && swingState === 'idle' && now - lastStepAt > C.STEP_COOLDOWN_MS) {
      lastStepAt = now;
      const horiz = Math.hypot(lx, lz);
      let dx = 0, dz = 1;
      if (horiz > 1.5) { dx = -lx / horiz; dz = -lz / horiz; }
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'move', dx: +(dx * C.STEP_SIZE).toFixed(2), dz: +(dz * C.STEP_SIZE).toFixed(2) }));
      $('last-swing').textContent = '👣 step — you moved!';
    }
  } else { moveX = 0; moveZ = 0; }

  // --- Sensor stream: only when it changed meaningfully (bandwidth + battery).
  // The PC uses this to tilt the on-screen racket AND to steer the player
  // (mx/mz) — it is not the hit path.
  if (now - lastSensorAt > 1000 / C.SENSOR_HZ) {
    const frame = {
      type: 'sensor',
      ax: +lx.toFixed(2), ay: +ly.toFixed(2), az: +lz.toFixed(2),
      rx: lastOrientation ? +(lastOrientation.beta - neutral.beta).toFixed(1) : 0,
      ry: lastOrientation ? +(lastOrientation.gamma - neutral.gamma).toFixed(1) : 0,
      mx: +moveX.toFixed(2), mz: +moveZ.toFixed(2),
    };
    const changed = !lastSentSensor || Math.abs(frame.ax - lastSentSensor.ax) > C.SENSOR_EPS
      || Math.abs(frame.ay - lastSentSensor.ay) > C.SENSOR_EPS || Math.abs(frame.ry - lastSentSensor.ry) > 3
      || Math.abs(frame.mx - (lastSentSensor.mx || 0)) > 0.1 || Math.abs(frame.mz - (lastSentSensor.mz || 0)) > 0.1;
    if (changed && ws && ws.readyState === 1) { ws.send(JSON.stringify(frame)); lastSentSensor = frame; }
    lastSensorAt = now;
  }
}
function handleOrientation(e) {
  if (e.beta == null) return;
  lastOrientation = { alpha: e.alpha || 0, beta: e.beta, gamma: e.gamma || 0 };
}
function sendSwing(peakMag, when) {
  if (!ws || ws.readyState !== 1 || playerIndex < 0) return;
  // Power: 0..1 from peak magnitude (threshold -> ~0.2, POWER_MAX -> 1).
  const power = clamp((peakMag - threshold * 0.5) / (C.SWING_POWER_MAX - threshold * 0.5), 0.15, 1);
  // Direction: rotationRate around the phone's long axis + orientation
  // relative to neutral. Forehand = swing across the body one way,
  // backhand = the other. Handedness flips the sign for left-handers.
  const rot = lastRotationRate.gamma || 0;
  const gammaRel = lastOrientation ? lastOrientation.gamma - neutral.gamma : 0;
  const handFlip = handedness === 'left' ? -1 : 1;
  const direction = (rot * handFlip + gammaRel * 0.5) >= 0 ? 'forehand' : 'backhand';
  // Aim: left/right from the phone's tilt at the peak (-1 = left, 1 = right).
  const aim = clamp(gammaRel / 45, -1, 1) * handFlip;
  ws.send(JSON.stringify({ type: 'swing', power: +power.toFixed(2), direction, aim: +aim.toFixed(2), timestamp: when }));
  $('last-swing').textContent = `💥 ${direction} · power ${Math.round(power * 100)}% · aim ${aim > 0 ? 'right' : aim < 0 ? 'left' : 'centre'}`;
}

// --- Join: the tap is what unlocks iOS motion permission -------------------
// iOS 13+: DeviceMotionEvent.requestPermission() MUST be called from a
// user gesture. Android: no permission needed — listeners just work.
$('join-btn').addEventListener('click', async () => {
  $('join-error').textContent = '';
  try {
    if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
      const r = await DeviceMotionEvent.requestPermission();
      if (r !== 'granted') { $('join-error').textContent = 'Motion permission denied — tap Join again and tap Allow.'; return; }
    }
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      try { await DeviceOrientationEvent.requestPermission(); } catch { /* orientation is optional */ }
    }
  } catch (err) {
    $('join-error').textContent = 'Could not ask for motion permission: ' + err.message;
    return;
  }
  window.addEventListener('devicemotion', handleMotion);
  window.addEventListener('deviceorientation', handleOrientation);
  requestWakeLock();
  connect();
  $('join-btn').textContent = 'Connecting…';
});
