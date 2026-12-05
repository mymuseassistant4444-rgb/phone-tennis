# 🎾 Phone Tennis

A 3D tennis game on your PC/laptop browser. **Your smartphone is the racket** — swing it in the air to hit the ball. No app install, no accounts, no database.

- **Display (PC):** 3D court in three.js — auto-moving players, real tennis scoring, slow-mo, instant replay, particles, screen shake, WebAudio sound.
- **Controller (phone):** motion sensors, on-phone swing detection, calibration, vibration + screen flash on every hit.
- **Server:** Node.js + Express + `ws`. Rooms in memory, 4-letter codes, QR join, 30-second reconnect grace.

## Quick start (local)

```bash
npm install
npm start
```

Open http://localhost:3000 on your PC. A room code + QR code appear.

## Testing with a phone

Phone sensors **only work over HTTPS** (or on `localhost`, which your phone is not). So for a real phone test, use one of the two options below — plain `http://192.168.x.x:3000` will open the page, but iOS/Android will block the motion sensors.

### Option A — Cloudflare Tunnel (free, 2 minutes, best for testing)

```bash
# in a second terminal, while `npm start` is running:
cloudflared tunnel --url http://localhost:3000
# (install: https://developers.cloudflare.com/cloudflare-one/connections/connect/downloads/
#  or: brew install cloudflare/cloudflare/cloudflared)
```

Copy the `https://xxxx.trycloudflare.com` URL it prints, open **that** URL on the PC browser (not localhost), scan the QR from the PC screen, and play. The tunnel URL changes every restart — that is normal for the free quick tunnel.

### Option B — Deploy to Render (free, permanent link)

1. Push this folder to a GitHub repo.
2. Go to https://dashboard.render.com → **New + → Web Service** → pick the repo.
3. Settings: **Runtime** Node, **Build Command** `npm install`, **Start Command** `npm start`. Free plan is fine.
4. Deploy. You get `https://phone-tennis-xxxx.onrender.com` — open that on the PC, scan the QR, play.
5. Note: the free plan sleeps after inactivity, so the first load can take ~30–60 s. That is Render, not the game.

## How to play

1. PC opens the site → room code + QR appear.
2. Phone scans the QR (or opens the link and types the code) → tap **Join**. On iPhone, tap **Allow** when it asks for motion access — the tap is what makes iOS show the prompt.
3. First phone = Player 1 (cyan), second = Player 2 (pink). Hold the phone like a racket, tap **Calibrate**.
4. Press **▶ START MATCH** on the PC. Player 1 serves: swing the phone up to serve.
5. Swing when the ball reaches you. Timing matters: a swing in the ±250 ms window hits; close to the ideal contact point = **PERFECT!** (faster ball + slow-mo). A wild swing = miss.
6. Aim left/right by tilting the phone at the moment of the swing. Harder swing = faster, deeper ball.

## Run on Windows with the free Cloudflare Tunnel
Unzip the folder, double-click **`start.bat`**, and wait for the public link (`https://....trycloudflare.com`) to appear — no account, no card. Open that link on the PC, scan the QR with your phone, and play. The link changes every time you run the file.
- First run: the file installs the Node dependencies (`npm install`) and downloads `cloudflared.exe` automatically (you need Node.js installed — https://nodejs.org, LTS).
- The game server runs on `http://localhost:3000` on your PC; the tunnel just exposes it.

## Training mode (wall) — the only mode for now
Solo training: you face a brick wall at the far end, hit the ball at it, and it comes straight back. No opponent, no points — the score is your rally: how many hits in a row before you let the ball drop twice on your side. Serve by swinging, then keep the rally going. Your best rally is saved on the PC.

**Organised movement:** the player no longer teleports toward the ball. Movement is velocity-based — the character accelerates into a run and decelerates to a smooth stop, leans into the run, and the legs actually swing while running. In training you stay in an organised baseline zone (mostly sideways shuffles, a little forward/back), always facing the wall.

**Moving in real life → moving in the game (4 ways):**
1. **📷 Webcam body tracking (new, the most direct):** on the PC lobby tap "Enable camera movement", allow the camera, stand in front of the PC. The camera watches your shoulders/hips (MediaPipe Pose, on-device — nothing is recorded or uploaded): move left/right in real life and your character moves left/right; step toward/away from the PC and they step toward/away from the wall. No phone needed for movement.
2. **Real steps (phone):** every real step moves your player in the direction you actually stepped — the direction comes from the step's own acceleration vector, not from the phone's tilt.
3. **Virtual joystick (phone):** drag the joystick on the phone screen — exact, no drift at all.
4. **Keyboard arrows (PC):** ← → ↑ ↓ move the player — exact, also handy for testing.
A weak auto-assist still helps you reach the ball, and if you stand still the game takes over. Honest limit: steps are dead-reckoning (a phone has no indoor position tracking), but the webcam method is true position tracking — you really are where your character is, left/right.

**Serve:** serves now fly on a high arc that clears the net by a safe margin (fixed 2026-12-05 — the old flat serve hit the net every time, human or AI).

**One phone only?** Pick **1 Player vs AI** on the PC and choose a difficulty. There is also a **Watch a demo rally** button — no phone needed at all.

## Controls (PC)

| Key | Action |
|---|---|
| P | Pause / resume |
| F | Fullscreen |
| R | Restart (back to lobby) |
| H | Clean mode — hides everything except the scoreboard (great for recording) |
| D | Debug overlay (ping, ball position, FPS) |
| M | Mute / unmute |

Phone: tap the 🎯 corner button any time to recalibrate. Sensitivity slider and left/right hand toggle are on the controller page.

## Scoring

Default is real tennis: 15 / 30 / 40 / deuce, first game wins the match (short format for clips). Switch to **First to 5 — quick** for short Reels clips. Serve alternates every point. Longest rally is saved in the PC browser (`localStorage`).

## Files

```
server.js                  Express + ws, rooms in memory, relay only
public/
  index.html / display.css / display.js    PC 3D display + game simulation
  controller.html / controller.css / controller.js   Phone racket
  shared.js                Tunable constants (court, physics, thresholds)
package.json
```

Tunable values live at the top of `public/shared.js` — swing threshold (default 15 m/s²), timing window (±250 ms), ball speed clamps, court size. Change them there, restart, done.

## Troubleshooting

**iOS permission popup never appears**
The prompt only shows from a real tap, and only over HTTPS. Make sure you opened the tunnel/Render `https://` link (not `http://` or a local IP), tapped **Join** (not just loaded the page), and are on iOS 13+. If you tapped **Don't Allow** once, iOS will not ask again: go to Settings → Safari → Motion & Orientation Access → on, then reload. Also check Settings → Safari → Privacy: "Motion & Orientation Access" must be on.

**Swing not detected**
First tap **Calibrate** while holding the phone like a racket. Then swing *sharply*, like a real forehand — a slow wave stays under the 15 m/s² threshold. If it still misses, drag the **Sensitivity** slider down (try 10–12). If the meter on the controller page never moves, the motion permission was not granted — see above.

**Lag / ball feels late**
- Use the same Wi-Fi for PC and phone, or better: the phone on 5 GHz Wi-Fi, PC wired.
- Check the ping in the PC debug overlay (key **D**) — under 60 ms is good, over 150 ms will feel floaty. Cloudflare Tunnel adds a little; Render's free region may add more depending on where you are.
- Close other tabs on the phone; motion at 60 Hz plus a browser game is real work for an old phone.

**QR code won't open / "Room not found"**
The QR encodes the exact URL the PC is on. If the PC is on `localhost`, the phone cannot reach it — use the tunnel/Render URL on the PC instead. If the code says "Room not found", the PC page was reloaded and made a new room: rescan the fresh QR. Codes are case-insensitive, 4 letters (no I / O).

**The game is too big / slow on the laptop**
Shadow map is capped at 1024 and pixel ratio at 1.5 on purpose. If it still stutters, close other apps, and use Chrome/Edge (best WebGL). The game targets 60 FPS on an average laptop with no dedicated GPU.

**A player drops mid-match**
The game pauses automatically. The same phone can rejoin its slot within 30 seconds (same browser, same room) and play resumes. After 30 s the slot frees up for a new phone.

## 5 suggested next features

1. **More sports on the same engine** — ping-pong (smaller court, faster ball, same swing detection), boxing (punch = swing, block = hold still), bowling (one big underarm swing, aim with tilt).
2. **Leaderboards** — longest rally + wins per room code, stored in `localStorage` on the PC, plus a simple "hall of fame" screen after the match.
3. **Skins** — racket colours, ball trails, court themes (night stadium, clay, grass) picked on the controller before the match.
4. **Tournaments / rematch flow** — best-of-3 games, a bracket for 4 phones, and a one-tap rematch button instead of going back to the lobby.
5. **Spectator mode + clips** — a third link (`/spectate`) that shows the match with a cinematic camera, and a one-tap "save last rally" that downloads the replay as a video for Reels.
