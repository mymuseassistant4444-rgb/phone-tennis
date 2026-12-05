// shared.js — constants shared by display + controller.
// Loaded as a plain <script> (not a module) on both pages, so it
// defines window.PHONE_TENNIS. Keep numbers here, not buried in code.
// ------------------------------------------------------------------
// TUNABLE VALUES — change these first when tuning the feel.
// ------------------------------------------------------------------
window.PHONE_TENNIS = {
  // Court (metres, real tennis proportions, slightly shrunk for fun)
  COURT_LENGTH: 23.77,      // baseline to baseline (z axis)
  COURT_WIDTH: 10.97,       // doubles width (x axis)
  SINGLES_WIDTH: 8.23,
  NET_HEIGHT: 1.07,
  NET_Z: 0,
  SERVICE_LINE_Z: 6.4,      // distance from net to service line

  // Ball physics
  GRAVITY: -18.0,           // m/s^2 (a little stronger than real = snappier rallies)
  BOUNCE_RESTORE: 0.72,     // energy kept on bounce (0..1)
  BALL_RADIUS: 0.35,        // slightly oversized so it reads on camera
  FIXED_DT: 1 / 120,        // physics timestep (s)
  MAX_BALL_SPEED: 38,       // m/s clamp — keeps rallies playable
  MIN_HIT_SPEED: 14,
  BASE_HIT_SPEED: 22,
  NET_CLEARANCE_Y: 1.85,    // min ball height over the net — below this a shot is re-arced, never a net fault by construction
  SERVE_MIN_FLIGHT: 0.85,   // serves fly longer (higher arc) than flat rally hits

  // Training mode (wall) — solo, player vs the wall only (2026-12-05).
  // The wall stands behind the far baseline; the player hits the ball
  // at it, it bounces off and comes back. No opponent, no points — the
  // score is the rally: how many hits in a row before the ball is let
  // drop twice on your side.
  WALL_Z: -13.5,          // wall plane (behind the far baseline at -11.885)
  WALL_HEIGHT: 4.0,
  WALL_WIDTH: 14,
  WALL_RETURN_SPEED: 20,  // speed of the ball coming back off the wall
  WALL_MISS_Z: 12.5,      // ball past this without a hit = rally over

  // Organised movement (training): velocity-based, no teleporting.
  // The player accelerates into a run and decelerates to a stop, stays
  // in the baseline zone, and runs sideways with a proper leg swing.
  PLAYER_ACCEL: 34,       // m/s^2 toward the desired run velocity
  PLAYER_DECEL: 26,       // m/s^2 when no input (smooth stop)
  PLAYER_MAX_SPEED: 7.5,
  TRAINING_ZONE_Z_MIN: 6.0,  // organised zone: near the baseline only
  TRAINING_ZONE_Z_MAX: 11.0,
  TRAINING_FWD_SPEED: 0.45,  // forward/back is slower than sideways (lateral game)

  // Real movement (phone -> player) — see controller.js
  MOVE_DEADZONE: 0.12,      // tilt below this is ignored (holding still)
  TILT_MOVE_RANGE: 30,      // degrees of tilt that map to full run speed
  STEP_THRESHOLD: 3.2,      // m/s^2 linear-accel peak that counts as a step
  STEP_COOLDOWN_MS: 350,
  STEP_SIZE: 0.55,          // metres the player moves per real step

  // Hit timing (the core skill mechanic)
  HIT_ZONE_RADIUS: 2.4,     // metres from player centre to accept a swing
  HIT_ZONE_HEIGHT: 2.8,
  TIMING_WINDOW_MS: 250,    // swing accepted ±250 ms around ideal contact
  PERFECT_DIST: 0.7,        // < this distance from ideal point = PERFECT
  GOOD_DIST: 1.4,           // < this = good, otherwise late/early

  // Swing detection (phone side)
  SWING_THRESHOLD: 15,      // m/s^2 after gravity removal — default
  SWING_COOLDOWN_MS: 300,
  SWING_POWER_MAX: 45,      // magnitude that maps to power = 1.0
  LOWPASS_ALPHA: 0.12,      // gravity filter: lower = smoother, laggier

  // Networking
  SENSOR_HZ: 60,
  SENSOR_EPS: 0.15,         // only send sensor frame if it changed this much
  RECONNECT_GRACE_MS: 30000,// a dropped phone keeps its slot for 30 s
  PING_INTERVAL_MS: 5000,

  // Players
  PLAYER_COLORS: ['#22d3ee', '#f472b6'], // P1 cyan, P2 pink
  PLAYER_NAMES: ['Player 1', 'Player 2'],
  PLAYER_SPEED: 7.5,        // auto-move speed (m/s) toward the ball
  PLAYER_HOME_Z: 9.5,       // baseline standing position

  // Scoring
  POINTS_LABELS: ['0', '15', '30', '40'],
  QUICK_MODE_TARGET: 5,     // "First to 5" mode
  SETS_TO_WIN: 1
};
