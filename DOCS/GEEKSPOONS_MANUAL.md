# GeekSpoons Manual

A thorough guide to installing, configuring, and operating the GeekSpoons Hammerspoon Workstation Controller.

---

## Table of Contents

1. [Overview](#overview)
2. [Requirements](#requirements)
3. [Installation](#installation)
4. [Configuration](#configuration)
5. [Features & How-Tos](#features--how-tos)
6. [Keyboard Hotkeys](#keyboard-hotkeys)
7. [Web Interface](#web-interface)
8. [HTTP API Reference](#http-api-reference)
9. [Architecture](#architecture)
10. [Attention Providers](#attention-providers)
11. [Background Scripts](#background-scripts)
12. [Troubleshooting](#troubleshooting)
13. [File Reference](#file-reference)

---

## Overview

GeekSpoons is a Hammerspoon configuration that transforms a tablet (or any browser) into a customizable control surface for your Mac. It runs an embedded HTTP server on port 8080 that serves a single-page web app with touch-friendly controls for:

- Microphone mute and push-to-talk
- Camera toggle (auto-detects the active meeting app)
- System audio device switching and volume control
- Screen capture and recording
- Spotify playback control
- App launching with smart focus
- Live unread/attention indicators for Slack, Teams, Outlook, and Google Messages
- Calendar "next up" with meeting join links
- Weather conditions

The system is designed for a single user on a local network. The Mac runs Hammerspoon with this config; the tablet connects over Wi-Fi to the Mac's IP on port 8080.

---

## Requirements

### Essential

- **macOS** (tested on macOS 14 Sonoma and later)
- **[Hammerspoon](https://www.hammerspoon.org/)** — install from the website or via Homebrew: `brew install --cask hammerspoon`
- **[Node.js](https://nodejs.org/)** — required for Slack/Teams unread count scripts and calendar ICS parsing. Any recent LTS version works (18+).

### Applications (optional but recommended)

- **Spotify** — for music control
- **Slack** — for unread counts (requires debug port setup, handled automatically)
- **Microsoft Teams** — for unread counts (requires debug port, set automatically via launchctl)
- **Microsoft Outlook** — for inbox unread counts (reads OSA sync logs)
- **Google Chrome** — for Google Messages unread count (requires "Allow JavaScript from Apple Events" enabled)
- **Google Messages PWA** (or any Chrome tab on messages.google.com)

### Tablet/Browser

- Any modern browser with JavaScript enabled
- For PWA fullscreen mode: Chrome, Safari, or Edge on iPad/Android tablet
- Connected to the same local network as the Mac

---

## Installation

### Step 1: Install Hammerspoon

Download from [hammerspoon.org](https://www.hammerspoon.org/) or:

```bash
brew install --cask hammerspoon
```

Launch Hammerspoon and grant it the Accessibility and Automation permissions it requests in System Settings > Privacy & Security.

### Step 2: Clone the config

```bash
cd ~/.hammerspoon
git init
git remote add origin <your-repo-url>
git pull origin main
```

Or simply copy the files into `~/.hammerspoon/`.

### Step 3: Install Node.js dependencies

```bash
cd ~/.hammerspoon/scripts
npm install
```

This installs `node-ical`, `luxon`, and `ws` (WebSocket client) used by the background scripts.

### Step 4: Configure environment

```bash
cd ~/.hammerspoon
cp .env.example .env
```

Edit `.env` with your values (see [Configuration](#configuration) below).

### Step 5: Reload Hammerspoon

Click the Hammerspoon menu bar icon and select "Reload Config", or press **Cmd+Alt+Ctrl+Shift+R**.

### Step 6: Open the web interface

On your Mac, open `http://localhost:8080`. On your tablet, open `http://<your-mac-ip>:8080` (find your Mac's IP in System Settings > Network).

### Step 7 (Optional): Install as PWA on tablet

In Safari/Chrome on your tablet, open the URL, tap Share, then "Add to Home Screen". Launch from the home screen icon for fullscreen, chromeless access.

---

## Configuration

All configuration is done through a `.env` file in `~/.hammerspoon/`. Copy `.env.example` to `.env` and edit:

### Required

| Variable | Description | Example |
|---|---|---|
| `CALENDAR_ICS_URL` | ICS feed URL for your calendar (Outlook: Settings > Calendar > Publish a calendar) | `https://outlook.office365.com/owa/calendar/.../calendar.ics` |
| `WEATHER_LOCATION` | City, state for weather (used with wttr.in) | `Arkadelphia, AR` |

### Optional

| Variable | Description | Default |
|---|---|---|
| `MESSAGES_APP_PATH` | Path to Google Messages PWA | `~/Applications/Chrome Apps.localized/Messages.app` |
| `CHATGPT_APP_PATH` | Path to ChatGPT app | `~/Applications/Edge Apps.localized/ChatGPT.app` |
| `OUTLOOK_OSA_PATH` | Path to Outlook OSA sync logs | `~/Library/Group Containers/UBF8T346G9.Office/Outlook/.../Osa` |
| `NODE_BIN_PATH` | Path to node binary | `$(which node)` |
| `HAMMERSPOON_SCRIPT_DIR` | Path to scripts directory | `~/.hammerspoon/scripts` |

### Chrome JavaScript from Apple Events

For Google Messages unread counts, Chrome must have this enabled:

1. Open Google Chrome
2. Go to **View > Developer > Allow JavaScript from Apple Events**
3. Ensure it's checked

Without this, the Messages provider will show "enable JS in Chrome" instead of unread counts.

---

## Features & How-Tos

### Microphone Control

- **Mic Mute Toggle**: Tap the mic button. Mutes system input devices, and sets the matching state in a Google Meet call tab if one is open. The button turns red and shows "MIC MUTED". A HUD overlay appears on your Mac screen confirming the state.
- **Push to Talk**: Press and hold the "PUSH TO TALK" button, or hold **Hyper+T** on the keyboard. While held, your mic is live; release to re-mute. The dashboard button holds the mic open on a 2.5-second lease that it renews while pressed, so a dropped connection or a sleeping tablet re-mutes by itself (see `ptt.lua`).
- **The system mute is the source of truth.** Native meeting apps (Teams, Zoom, Slack, Webex) are deliberately *not* sent mute keystrokes: their shortcut is a blind toggle, and one missed press left the app inverted from the dashboard. Leave yourself unmuted in the app and mute from here. The trade-off is that the app shows you as unmuted, and if the app itself mutes you (e.g. joining a large meeting) you must unmute there once. `SEND_NATIVE_MUTE_KEYS` in `meeting.lua` restores the old behaviour.
- **How it works**: Uses CoreAudio hardware muting plus input volume as a soft mute backup. For Google Meet, interacts directly with the Meet call tab via Chrome JXA (asynchronously, queued) without needing focus.

### Camera Toggle

- Tap the camera button to toggle your camera in the active meeting app.
- Picks the target in this order: the frontmost native meeting app; a Google Meet call tab; an app whose window title shows a call (Zoom, Slack huddle); then Webex, then Teams. Teams is last because it is always running.
  - **Google Meet (Chrome)**: Directly toggles camera in the active Meet tab via Chrome JXA without stealing window focus
  - **Teams**: Cmd+Shift+O
  - **Zoom**: Cmd+Shift+V
  - **Slack Huddles**: Cmd+Shift+V
  - **Webex**: Cmd+Shift+V
- The button shows "CAM ACTIVE" (green) when your camera is in use, or "CAMERA" (neutral) when idle. Camera status is polled every 2 seconds using the native `hs.camera` API.

### Audio Device Management

- **Cycle Output**: Tap the speaker button to cycle through available output devices. Automatically pairs the matching input device (e.g., switching to AirPods sets both output and input to AirPods).
- **Mute Sound**: Tap the mute button to mute/unmute system audio output.
- **Volume**: Tap Vol+ or Vol- to adjust output volume in 5% increments.

### Screen Capture

- **Screenshot Selection**: Tap to trigger macOS screenshot selection (Cmd+Shift+4). The screenshot goes to your clipboard with a floating thumbnail for markup.
- **Record Screen**: Tap to open the macOS screen recording toolbar (Cmd+Shift+5). Select recording mode from the toolbar.

### Spotify Control

- **Play/Pause**: Tap the large circular button
- **Next/Previous**: Tap the skip buttons
- **Shuffle/Repeat**: Toggle buttons light up green when active
- **Like**: Heart button saves the current track to your library
- **Playlist Chooser**: Tap the track info area to open a playlist modal where you can select and play any playlist
- **Open Spotify**: Tap the Spotify icon button to launch/focus the Spotify app
- **Album Artwork**: Automatically fetched from the iTunes API and displayed as a blurred background behind the track info. Artwork is cached in-memory so repeated tracks don't refetch.
- **Progress Bar**: Shows current position and total duration, updated every second

### App Launcher

The bottom-right grid shows app icons. Tap to launch or focus the app:

- **Chrome, Teams, Slack, Outlook, Firefox**: Standard apps launched from `/Applications/`
- **Messages, ChatGPT**: PWA apps launched from `~/Applications/` (paths configurable via env vars)

Smart launch behavior:
- If the app is already running with a window, it just focuses the existing window
- If the app is running but has no windows (e.g., closed all windows), it reopens and maximizes
- If the app is not running, it launches fresh and maximizes the window when it appears

### Calendar (Next Up)

- Shows the title, time, and duration of your next meeting (or current meeting if one is in progress)
- Time remaining is color-coded:
  - **Red** (< 1 hour): "in 45 min"
  - **Yellow** (1-2 hours): "in 1 hr 23 min"
  - **Yellow** (2-24 hours): "in 5 hours"
  - **Grey** (> 24 hours): "in 3 days"
- All-day events never appear on the tile — they would otherwise show as "NOW" for 24 hours and mask real meetings.
- Tap the tile to open the schedule modal, which lists all of today's events (all-day entries shown as "All day", past entries dimmed) plus the next 5 upcoming events.
- Calendar data is fetched from your ICS feed every 60 seconds using `node-ical` for full recurrence support (RRULE, EXDATE, RDATE, BYDAY, etc.)

### Weather

- Shows current temperature, condition, feels-like, humidity, and rain chance
- Background image changes based on weather condition (sunny, cloudy, rainy, snow, fog, partly cloudy) using Unsplash photos
- Refreshes every 10 minutes from [wttr.in](https://wttr.in)

### Attention Indicators

Each app launcher tile shows an attention badge when there are unread items:

- **Slack**: Channel unread count (amber) and DM count (red). DMs are marked urgent.
- **Teams**: People/DMs (red, urgent), meetings (amber), channels (amber)
- **Outlook**: Inbox unread count (amber)
- **Google Messages**: Unread conversation count (amber)

The app tiles glow with colored borders:
- **Amber border**: has unread items (attention level)
- **Red border**: has urgent items (DMs/mentions)
- **Dashed grey border**: app not running or unreadable
- **Green border**: app is loading

---

## Keyboard Hotkeys

For when you don't have the tablet handy, these global hotkeys work from anywhere on your Mac:

| Hotkey | Action |
|---|---|
| **Cmd+Alt+Ctrl+Shift+R** | Reload Hammerspoon config |
| **Cmd+Alt+Ctrl+Shift+M** | Toggle mic mute |
| **Cmd+Alt+Ctrl+Shift+T** (hold) | Push to talk — live while held. Bind it to a firmware key that holds the chord down, not a tap macro |
| **Cmd+Alt+Ctrl+Shift+Space** | Spotify play/pause |
| **Cmd+Alt+Ctrl+Shift+S** | 50/50 window split (focused window left, next window right) |

The "Hyper Key" is Cmd+Alt+Ctrl+Shift. If you use a keyboard with a Hyper key remap (e.g., via Karabiner-Elements), these become single-key shortcuts.

---

## Web Interface

The web app is served at `http://<mac-ip>:8080` and is designed for landscape tablet use.

### Polling

The interface uses two polling cycles:

- **Fast poll (1s)**: Mic, camera, audio, Spotify — values that change in real time
- **Slow poll (10s)**: Attention indicators, calendar, weather — values that change slowly

This reduces unnecessary processing while keeping real-time controls responsive.

### Connection Status

If the server becomes unreachable, a red "CONNECTION LOST — RETRYING" banner appears at the top of the screen after 3 consecutive failed polls. It disappears automatically when the connection is restored.

### Board Designs

The board has several designs. Tap the **GEEKSPOONS** wordmark in the top-left corner to switch.

| Design | URL | Idea |
|---|---|---|
| Next | `/next` | v2. The 12-hour dial (rim carries the next eleven hours, hatched when not accepted, clashes on an inner ring) beside the reactive stage from `B.stage`. No agenda list, volume, output, SNAP or REC |
| Horizon | `/horizon` | v2. Slab clock, the reactive stage from `B.stage`, and the strip chart of the day sliding under a fixed now line (hatched when not accepted, clashes in lanes). No album art, volume, output, SNAP or REC |
| Terminal | `/terminal` | v2. Green-phosphor console. The STATUS box is the main readout (stretched clock, MODE, the count, a text progress bar); the right-hand box runs one program per mode from `B.stage`: the calendar listing, a reverse-video incoming call, the session, tomorrow. No volume, output, SNAP or REC |
| Halo | `/halo` | v2. No panels: the board says the situation in plain sentences (free for, starts in, left, on a call, that is the day), including who is in the meeting, a clash, a meeting not accepted and one not joined. The day is one arc with a light at now, and the glow colour is the mode. Keys double in height on a call. No volume, output, SNAP or REC |
| Neon (v2, home) | `/` | v2. Yellow slab with the clock and day bar (turns red when the mic is live) beside the reactive stage from `B.stage`. No job queue, volume, output, SNAP or REC |
| Cluster | `/cluster` | v2. Truck instrument panel. Tach is the share of a meeting gone (only for a meeting you are in), speedo is minutes left or minutes to the next, and the driver-information screen carries the clock, the meeting in focus with who is in it, the trip computer and what follows. Five minutes out the screen is taken over by an alert with a large JOIN. The gear selector is the mic and the call: P muted, N muted on a call, D live. Keys double in height on a call. No volume, output, SNAP or REC |
| Nixie | `/nixie` | v2. A nixie instrument in three areas. Clock: six tubes on a walnut plinth with a second register of four small tubes beside them and neon lamps saying what the big tubes show (they switch: time, countdown, time left, call timer). Schedule: an engraved brass plate with the day's figures, a timeline of the day, the meeting in focus and what follows. Side: communications, a compact player with album art, and the weather. Presentation only; all of it comes from `B.stage`. Push to talk lights amber. No volume, output, SNAP or REC |
| Quartz | `/quartz` | v2. 80s digital watch whose LCD is the whole reactive display: seven-segment time, a second seven-segment register (free for, starts in, time left, on a call, tomorrow's first meeting), a row of blocks (the day, or the meeting running down) and a dot-matrix zone filled by `B.stage`. LCD backlight goes red when the mic is live. No alarm list, volume, output, SNAP or REC |
| Basecamp | `/basecamp` | v2. Lakeside camp as a park poster. Sky follows the time of day and the weather; campfire is the mic; the boat leaves the dock only for a call you are on (sits mid-lake for an unscheduled one); the bobber twitches five minutes out and goes under for a meeting that started without you; a clash hangs a canvas tag under the trail sign. Keys double in height on a call. No volume, output, SNAP or REC |
| Arkansas | `/arkansas` | v2. Ozarks poster with the state flag's diamond in the sky. Diamond holds the clock; the flag's four stars are the unread counts; the 25 band stars run down for a meeting you are in (or turn gold in the last 25 minutes before one); mic live turns the landscape flag red. The crag holds the meeting in focus with who is in it, each ridge a later meeting, a clash or skipped meeting is a cream ticket above the river, and a large JOIN hangs under the diamond five minutes out. Layout does not change by mode. No volume, output, SNAP or REC |
| Brief | `/brief` | v2. Changes shape with the day: `free` (how long you have, who and what is next), `soon` (five minutes out, one large JOIN), `live` (time left, hard-stop warning, large controls), `eod` (the shape of tomorrow). Uses organizer, attendees and tentative status from the calendar helper. No volume, output, SNAP or REC |
| Monitor | `/monitor` | v2. Terminal system monitor for your day: a dotted load graph with an inset clock, meters for booked / tentative / done / free hours, unread counts as meters, and a process table of meetings with the one in focus highlighted. Collapses to a single `incoming` or `session` pane five minutes out and in a meeting. Gradients stop at orange; no volume, output, SNAP or REC |
| Hi-Fi | `/hifi` | v2. A vacuum fluorescent display from a mid-90s hi-fi, filling a black brushed faceplate. Blue-green seven-segment digits with ghost segments for the count that matters now and the clock, dot-matrix characters for the meeting in focus, a row of annunciators (MIC MUTED, ON AIR, ON CALL, CAMERA, NOT ACCEPTED, DOUBLE BOOKED, HARD STOP, PLAY), the day as a row of segments and what follows. Amber five minutes out, with a JOIN key that appears beside the transport keys. A display technology, not a set of metaphors: the data is plain. No volume, output, SNAP or REC |

Every design keeps MIC, PUSH TO TALK and CAMERA in the same place along the bottom, shows the clock permanently, and marks a live mic across the whole screen. A JOIN control appears on a meeting that is running or starts within 15 minutes.

The tablet lays the page out at 961x601 CSS pixels, not the panel's 1280x800 (the live figure is `tablet.screen` in `/api/status`). Size a design in `vw` / `vh`, keep `px` for hairlines and the smallest text, and test it at 961x601.

A design is one HTML file holding its markup, CSS and a `Board.render(now)` function. Everything that talks to the Mac lives in `board-core.js`; the element ids it looks for are listed at the top of that file.

The incoming-call banner and the glitch live in `board-core.js` and are opt-in: a design gets the banner by including a `#call` element, and the glitch by styling `body.glitch`, which the core holds for a third of a second on a change of state. Designs that include neither are unaffected.

Designs and skins are discovered from the files in the config directory (`GET /api/boards` returns the list the switcher shows). Nothing else needs editing, and Hammerspoon does not need a reload:

- **Add a design:** create `board-<id>.html`. It needs `<html data-board="<id>">`, `<meta name="board" content="Name|short note">`, and `<script src="/board-core.js">` followed by a script that sets `Board.render` and calls `Board.start()`. It is served at `/<id>`.
- **Add a skin** (same layout, different colours or decoration): create `skin-<board id>-<skin id>.css` whose first line is `/* skin: Name | short note */`. It is loaded on top of that design at `/<board id>?skin=<skin id>` and listed under it in the switcher. A skin restates only what it changes, usually the CSS variables at the top of the design file.
- Ids are lowercase letters and digits only.
- Keep red for "mic live" and "urgent" in any skin.

Included skins: `skin-next-holiday.css` (Holiday) and `skin-terminal-amber.css` (Amber).

The switch is not remembered: reloading `/` always returns to the home design.

#### Running 24/7 on the tablet

- **Self-update**: `/api/status` carries `version`, the newest modification time of the board files in the config directory with their count (`boardVersion()` in `server.lua`, cached 5 s). A board remembers the version it loaded with and reloads itself when it changes (`checkVersion()` in `board-core.js`), so an edit reaches a tablet nobody touches. It shows `UPDATING` first, waits while the mic is live, a call is on or the talk key is held, and reloads at most once per 20 s (remembered in `sessionStorage`; if that is refused it does not reload at all). A page loaded before this existed has to be reloaded by hand once. Saving a `.lua` file still reloads Hammerspoon as before; the tablet then catches up by itself.
- **Browser**: since 2026-12-07 the tablet runs Chrome installed as an app (the page reports 961x577, not kiFOSSk's 961x601). kiFOSSk opens its own settings on a long press anywhere, which cancels the held PUSH TO TALK key; Chrome as an app does not.
- **Pixel shift**: the board nudges its whole layout by up to 3px every 3 minutes, so static elements don't sit on the same LCD pixels all day (`shiftBoard()` in `board-core.js`).
- **Tablet battery**: on a touch device served over HTTPS, the board reads the tablet's own battery, shows it in the top bar (`BAT 78%`, with `+` while charging) and reports it to the Mac once a minute and on every change. The reading appears in `/api/status` as `tablet` (`supported`, `level`, `charging`, `ageSecs`, and `screen`: the page's size in CSS pixels and its pixel ratio, e.g. `962x601x1.33`, which is what a design actually has to fit) and is absent until a tablet has reported; it is cleared by a Hammerspoon reload. Desktop browsers do not report. Nothing acts on the reading yet: it is there so a smart plug can later hold the charge between limits.
- **No on-screen mute pill on the Mac**: the tablet is the mic status display. The Mac shows only the brief HUD when the state changes.

#### What else the tablet's browser can tell us (ideas, not built)

The board is served over HTTPS, which unlocks more of the browser than the battery reading. This is what Android's browser engine supports in general; only battery has been confirmed on the kiosk app, which embeds a cut-down browser. A throwaway probe page that tests each item and posts the result to the Mac would settle the rest in one reload.

| Capability | Use here | Notes |
|---|---|---|
| Time to empty / time to full | Show beside `BAT nn%` | Same battery object we already read (`dischargingTime`, `chargingTime`) |
| Offline shell (service worker) | Board shows "link lost" and recovers by itself instead of a browser error page when the Mac sleeps | Top pick |
| Sound and speech | Chime or speak before a meeting, or when the mic goes live | Usually needs one tap after each page load before audio is allowed |
| Screen wake lock | Keep the screen on | Probably redundant: the kiosk app already does it |
| Page visibility | Mac knows whether the board is actually on screen, not just that the tablet is alive | The board already stops polling while hidden |
| Motion sensors | Thump the desk to mute | Gimmick; typically no permission prompt on Android |
| Network quality | Connection type, rough speed and latency | Not Wi-Fi signal strength or network name |
| Microphone / camera | Room noise level; dim the board when nobody is there | Kiosk app must grant permission; a camera pointed at the desk all day for a small payoff |

Not available to a web page: screen brightness (read or set), device temperature, battery health, Bluetooth, USB, notifications.

The idle clock below belongs to the original dashboard at `/classic` only.

### Idle Clock

When nothing needs attention the board is replaced by a dim clock that still shows mic state, unread count and the next meeting. It drifts to a new position every minute. Any touch brings the board back.

The clock shows only when all of these hold:

- The Mac allows it (`idle.lua`, the `idle` field of `/api/status`): no call in progress (mic or camera in use), no push-to-talk hold, no urgent (red) badge, and the Mac untouched for 3 minutes or its screen locked/asleep
- The tablet has not been touched for 3 minutes
- No meeting is in progress or starting within 10 minutes
- No modal is open and the last status poll succeeded

To see why it isn't showing: `curl -s localhost:8080/api/status` and read `idle.blockers`. To preview it, open the dashboard with `?clock=1` and wait 5 seconds.

### Request Origin Check

`/api/action/*` accepts POST only, and refuses browser requests that come from another site (via `Sec-Fetch-Site` / `Origin`). Requests with no `Origin` header (curl, scripts) are allowed — LAN devices are trusted; this only stops a web page from using a LAN browser to press buttons. If a reverse proxy doesn't pass the original `Host` header, list its hostname in `DASHBOARD_ORIGINS` in `.env`. The API no longer sends CORS headers.

### PWA Installation

For fullscreen tablet use:

1. Open `http://<mac-ip>:8080` in Safari or Chrome on your tablet
2. Tap the Share button
3. Select "Add to Home Screen"
4. Launch from the home screen icon — it runs fullscreen with no browser chrome

A `manifest.json` and service worker are served automatically for PWA compatibility.

---

## HTTP API Reference

### `GET /api/status`

Returns the full system state as JSON. Polled by the web interface.

```json
{
  "micMuted": false,
  "audio": {
    "name": "MacBook Pro Speakers",
    "inputName": "MacBook Pro Microphone",
    "volume": 43,
    "inputVolume": 73,
    "isMuted": false
  },
  "spotify": {
    "isRunning": true,
    "isPlaying": true,
    "track": "Track Name",
    "artist": "Artist",
    "album": "Album",
    "shuffle": false,
    "repeatState": false,
    "position": 45,
    "duration": 180
  },
  "attention": {
    "slack": { "severity": "attention", "count": 3, "label": "3 ch", "segments": [...] },
    "teams": { "severity": "none", "count": 0, "label": "" },
    "outlook": { "severity": "unreadable", "count": 0, "label": "not running" },
    "messages": { "severity": "none", "count": 0, "label": "" }
  },
  "camera": {
    "inUse": false,
    "blocked": false,
    "frontCamera": false,
    "externalCamera": false,
    "teamsRunning": false
  },
  "nextUp": {
    "available": true,
    "title": "Team Standup",
    "start": "2026-08-10T14:30:00.000Z",
    "end": "2026-08-10T14:35:00.000Z",
    "duration": 5,
    "meeting": true,
    "meetingType": "Teams",
    "joinURL": "https://teams.microsoft.com/..."
  },
  "weather": {
    "available": true,
    "location": "Arkadelphia, AR",
    "temp": "72",
    "feelsLike": "74",
    "humidity": "65",
    "rainChance": 20,
    "condition": "Partly cloudy",
    "backgroundUrl": "https://images.unsplash.com/..."
  }
}
```

### `POST /api/action/{action}`

Triggers an action. Send with `body: '{}'`. Returns `{"status": "ok"}` (or error JSON).

#### Actions that return data

| Action | Response field |
|---|---|
| `mute_toggle` | `micMuted` (bool) |
| `talk_start` | `micMuted` (bool, always false) |
| `talk_hold` | `held` (bool — false if there is no lease to renew), `micMuted` (bool) |
| `talk_stop` | `micMuted` (bool, always true) |

Push-to-talk is leased (`ptt.lua`). `talk_start` opens the mic for 2.5 seconds; the dashboard sends `talk_hold` every 700ms while the button is held to renew it. If the renewals stop — tablet asleep, WiFi drop, page reload, cancelled touch — the server re-mutes by itself. A config reload mid-hold also re-mutes on startup.
| `audio_mute` | `audioMuted` (bool) |

#### Fire-and-forget actions

| Action | Description |
|---|---|
| `cam_toggle` | Toggle camera in active meeting app |
| `audio_cycle` | Cycle to next audio output device |
| `audio_volup` | Volume up 5% |
| `audio_voldown` | Volume down 5% |
| `snap_selection` | Screenshot selection to clipboard |
| `record_screen` | Open screen recording toolbar |
| `app_chrome` | Launch/focus Chrome |
| `app_messages` | Launch/focus Messages PWA |
| `app_chatgpt` | Launch/focus ChatGPT |
| `app_teams` | Launch/focus Teams |
| `app_slack` | Launch/focus Slack |
| `app_outlook` | Launch/focus Outlook |
| `app_firefox` | Launch/focus Firefox |
| `spotify_playpause` | Toggle play/pause |
| `spotify_next` | Next track |
| `spotify_prev` | Previous track |
| `spotify_shuffle` | Toggle shuffle |
| `spotify_repeat` | Toggle repeat |
| `spotify_like` | Like current track |
| `spotify_open` | Open/focus Spotify app |
| `window_next_screen` | Move focused window to next display |
| `window_split` | 50/50 window split |
| `tablet_battery?supported=1&level=78&charging=0` | Sent by the board itself: stores the tablet's battery reading for `/api/status` |

### `POST /api/action/play_uri?track={uri}&context={uri}`

Plays a specific Spotify track URI within a context (playlist/album). Used by the playlist chooser modal.

### `GET /api/debug/attention`

Debug endpoint showing cached attention state and window titles for Outlook, Teams, Slack, and Messages. Useful for troubleshooting.

### Other endpoints

| Path | Description |
|---|---|
| `GET /` | The board, home design "Neon" (`board-neon.html`) |
| `GET /horizon` | Board design "Horizon" (`board-horizon.html`) |
| `GET /terminal` | Board design "Terminal" (`board-terminal.html`) |
| `GET /halo` | Board design "Halo" (`board-halo.html`) |
| `GET /neon` | Board design "Neon" (`board-neon.html`) |
| `GET /guide`, `/cluster`, `/nixie`, `/quartz`, `/basecamp`, `/arkansas`, `/brief` | The other board designs (`board-<id>.html`) |
| `GET /classic` | The original dashboard (`index.html` + `app.css` + `app.js`); not in the switcher |
| `GET /<id>` | Any other `board-<id>.html` in the config directory |
| `GET /api/boards` | The designs and skins found on disk (feeds the switcher) |
| `GET /api/agents` | Which agents are waiting on the owner, merged from the bridges (see "Agents waiting on you") |
| `GET /skin-<board>-<skin>.css` | A skin stylesheet |
| `GET /manifest.json` | PWA manifest |
| `GET /sw.js` | Service worker |
| `GET /icon.svg` | App icon |

---

## Architecture

### Module Structure

```
~/.hammerspoon/
├── init.lua              # Entry point: loads modules, starts services, hotkeys
├── env.lua               # .env file parser
├── server.lua            # HTTP server + API endpoints
├── board-core.js         # Shared by every board design: mic/PTT/camera, actions, polling, switcher
├── board-next.html       # Board design "Next" (home): dial + agenda
├── board-horizon.html    # Board design "Horizon": slab clock + timeline
├── board-terminal.html   # Board design "Terminal": green-phosphor console
├── board-halo.html       # Board design "Halo": plain words + day arc
├── board-neon.html       # Board design "Neon": yellow slab street-tech HUD
├── board-cluster.html,
│   board-nixie.html, board-quartz.html, board-basecamp.html, board-arkansas.html   # More board designs (see Board Designs)
├── index.html            # Original dashboard, now served at /classic
├── attention.lua         # Attention provider registry + background cache
├── camera.lua            # Camera status via hs.camera (polls every 5s)
├── calendar.lua          # Calendar ICS fetcher (runs node script every 60s)
├── weather.lua           # Weather fetcher (curl wttr.in every 10min)
├── spotify.lua           # Spotify control via AppleScript
├── mute.lua              # Mic mute with HUD overlay
├── meeting.lua           # Camera toggle (auto-detects meeting app)
├── audio.lua             # Audio device switching and volume
├── screenshot.lua        # Screenshot shortcuts
├── record.lua            # Screen recording shortcut
├── apps.lua              # Smart app launcher
├── window.lua            # Window management (move to screen, split)
├── providers/
│   ├── slack.lua         # Slack unread (reads cache file, falls back to root-state.json)
│   ├── teams.lua         # Teams unread (reads cache file, falls back to dock badge)
│   ├── outlook.lua       # Outlook unread (reads OSA sync logs)
│   └── messages.lua      # Messages unread (JXA via Chrome)
├── scripts/
│   ├── refresh_attention.sh  # Launches node scripts in background
│   ├── slack_unread.js       # Slack unread via Chrome DevTools Protocol (port 9222)
│   ├── teams_unread.js       # Teams unread via Chrome DevTools Protocol (port 9223)
│   ├── calendar_ics.js       # ICS parser using node-ical + luxon
│   └── package.json          # Node dependencies
└── .env                  # Your configuration (gitignored)
```

### Data Flow

```
Tablet (browser)
    │
    │  HTTP GET /api/status (1s fast / 10s slow)
    ▼
server.lua (hs.httpserver on port 8080)
    │
    ├── mute.isMuted()           → direct CoreAudio check
    ├── audio.getStatus()        → direct CoreAudio check
    ├── camera.getStatus()       → cached (hs.camera polls every 5s)
    ├── spotify.getStatus()      → single AppleScript call (batched)
    ├── attention.getStatus()    → cached (providers refresh every 60s)
    ├── calendar.getStatus()     → cached (node script runs every 60s)
    └── weather.getStatus()      → cached (curl runs every 10min)

Attention providers (background refresh):
    refresh_attention.sh → slack_unread.js → /tmp/slack_attention.json
                         → teams_unread.js → /tmp/teams_attention.json
    outlook.lua → reads OSA sync logs directly
    messages.lua → JXA via Chrome (synchronous, in provider)
```

### Slack Debug Port

Slack 4.53+ refuses to launch with `--remote-debugging-port` against its default profile (`--user-data-dir` must point outside it), so the automatic kill-and-relaunch that GeekSpoons used to perform has been removed. The only way to get port 9222 back is a separate Slack profile via `--user-data-dir`, which was judged not worth a second login.

Slack unread counts therefore come from the `root-state.json` fallback: `providers/slack.lua` reads `~/Library/Application Support/Slack/storage/root-state.json` for total unread and mention counts. The fallback has no channel/DM split: any mentions mark Slack urgent (red), otherwise unreads mark it attention (amber).

### Teams Debug Port

Teams (WebView2) does respect environment variables. GeekSpoons sets this globally at startup:

```bash
launchctl setenv WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS "--remote-debugging-port=9223"
```

Teams must be launched after Hammerspoon starts (or relaunched) for this to take effect.

---

## Attention Providers

### Slack (`providers/slack.lua`)

- **Primary**: Reads `/tmp/slack_attention.json` written by `slack_unread.js` (Chrome DevTools Protocol on port 9222). Counts unread channels and DMs by scraping Slack's sidebar DOM.
- **Fallback**: Reads `~/Library/Application Support/Slack/storage/root-state.json` for raw unread/highlight counts.
- **Severity**: DMs = urgent (red), channels only = attention (amber)

### Teams (`providers/teams.lua`)

- **Primary**: Reads `/tmp/teams_attention.json` written by `teams_unread.js` (Chrome DevTools Protocol on port 9223). Counts unread people, meetings, and channels by scraping Teams' sidebar tree.
- **Fallback**: Reads the Dock badge via AXUIElement traversal.
- **Severity**: People/DMs = urgent (red), meetings + channels = attention (amber)

### Outlook (`providers/outlook.lua`)

- **Primary**: Reads Outlook's OSA (Outlook Service API) sync logs in `~/Library/Group Containers/UBF8T346G9.Office/Outlook/.../Osa/`. Searches the 5 most recent sessions for GetFolder response files, decompresses the XML, and extracts the Inbox unread count.
- **Freshness**: Only GetFolder files modified within the last 2 hours are considered valid. Older files return "unreadable" to avoid stale counts.
- **Severity**: Inbox unread > 0 = attention (amber)

### Google Messages (`providers/messages.lua`)

- **Primary**: Executes JavaScript via Chrome's AppleScript interface (JXA) to count `a.list-item` elements with `.unread` children on the messages.google.com tab.
- **Requirements**: Chrome must be running with a tab on messages.google.com, and "Allow JavaScript from Apple Events" must be enabled.
- **Severity**: Unread conversations > 0 = attention (amber)

---

## Background Scripts

### `scripts/refresh_attention.sh`

A bash script launched by `init.lua` every 60 seconds. It:

1. Validates Node.js is available
2. Launches `slack_unread.js` and `teams_unread.js` in parallel as background processes
3. Redirects stdout to cache files (`/tmp/slack_attention.json`, `/tmp/teams_attention.json`)
4. Detaches immediately so `hs.execute` returns without blocking
5. Reaps background processes with `wait`

Uses `set -euo pipefail` for robust error handling. Logs stderr to `/tmp/refresh_attention.log`.

### `scripts/slack_unread.js`

Connects to Slack's Chrome DevTools Protocol on port 9222, finds the Slack client tab, and executes JavaScript to count unread channels and DMs. Has a 3-second timeout. Outputs JSON to stdout.

### `scripts/teams_unread.js`

Connects to Teams' Chrome DevTools Protocol on port 9223, finds the Teams page tab with the most tree items, and executes JavaScript to count unread people, meetings, and channels. Has a 5-second overall timeout and a 3-second per-tab probe timeout. Outputs JSON to stdout.

### `scripts/calendar_ics.js`

Fetches the ICS feed URL, parses it with `node-ical` (full RRULE/EXDATE/RDATE support), filters to upcoming events, and finds the current or next meeting. Uses Luxon for timezone-aware time handling (auto-detects system timezone). Outputs JSON to stdout.

---

## Troubleshooting

### Server not starting

1. Check Hammerspoon console for Lua errors (menu bar > Console)
2. Verify port 8080 isn't in use: `lsof -i :8080`
3. Try reloading: Cmd+Alt+Ctrl+Shift+R
4. Check that all `require()`d modules exist and have no syntax errors

### Slack unread counts not working

1. Slack counts come from the `root-state.json` fallback — port 9222 is not expected to be open
2. Check `/tmp/refresh_attention.log` for errors
3. Check `/tmp/slack_attention.json` for output; errors there push the provider to the fallback

### Teams unread counts not working

1. Verify the debug port env var is set: `launchctl getenv WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`
2. If empty, restart Hammerspoon, then restart Teams
3. Check `lsof -i :9223` should show LISTEN
4. Check `/tmp/teams_attention.json` for output

### Outlook unread counts not working

1. Verify Outlook is running
2. Check the OSA path exists: `ls ~/Library/Group\ Containers/UBF8T346G9.Office/Outlook/Outlook\ 15\ Profiles/Main\ Identity/Osa/`
3. If the path is different, set `OUTLOOK_OSA_PATH` in `.env`
4. Outlook must have synced recently — counts expire after 2 hours

### Google Messages unread counts not working

1. Open Chrome and navigate to messages.google.com
2. Enable **View > Developer > Allow JavaScript from Apple Events**
3. The provider will show "enable JS in Chrome" if this isn't enabled
4. It will show "no Messages tab" if no tab is open on messages.google.com

### Calendar not loading

1. Verify your ICS URL is correct in `.env`
2. Test the URL in a browser — it should download a .ics file
3. Check that Node.js is installed: `which node`
4. Run the script manually: `node ~/.hammerspoon/scripts/calendar_ics.js "YOUR_ICS_URL"`

### Weather not loading

1. Verify your weather location in `.env`
2. Test the API: `curl -s "https://wttr.in/Your+City?format=j1" | head -20`
3. Check Hammerspoon console for errors

### Spotify not responding

1. Ensure Spotify is running and has a main window open
2. The status shows "Spotify Not Running" if the app isn't detected
3. Grant Hammerspoon automation permission for Spotify in System Settings > Privacy & Security > Automation

### Camera status not updating

1. Camera status polls every 2 seconds using `hs.camera`
2. Check that no other app is blocking camera access
3. The button shows "CAM ACTIVE" (green) when in use, "CAM OFF" (red) when Teams is running but camera is off, "CAMERA" (grey) when idle

### Tablet can't connect

1. Ensure both devices are on the same network
2. Find your Mac's IP: System Settings > Network, or `ifconfig | grep inet`
3. Try `http://<mac-ip>:8080` in the tablet browser
4. Check macOS firewall settings (System Settings > Network > Firewall)
5. If using a VPN, it may block local network access

---

## File Reference

| File | Lines | Description |
|---|---|---|
| `init.lua` | ~166 | Entry point, module loading, hotkeys, app watchers |
| `env.lua` | ~42 | `.env` file parser |
| `server.lua` | ~218 | HTTP server, API routing, action dispatch |
| `index.html` | ~2020 | Web interface (single-page app) |
| `attention.lua` | ~95 | Provider registry, background cache, loading state |
| `camera.lua` | ~55 | Camera status via `hs.camera` |
| `calendar.lua` | ~53 | ICS calendar fetcher (async via `hs.task`) |
| `weather.lua` | ~107 | Weather from wttr.in (async via `hs.task`) |
| `spotify.lua` | ~135 | Spotify control via batched AppleScript |
| `mute.lua` | ~128 | Mic mute with HUD canvas overlay |
| `meeting.lua` | ~42 | Camera toggle with meeting app auto-detection |
| `audio.lua` | ~146 | Audio device switching, volume, mute |
| `screenshot.lua` | ~38 | Screenshot keyboard shortcuts |
| `record.lua` | ~9 | Screen recording shortcut |
| `apps.lua` | ~128 | Smart app launcher with window polling |
| `window.lua` | ~49 | Window move-to-screen and 50/50 split |
| `providers/slack.lua` | ~80 | Slack unread (cache + root-state fallback) |
| `providers/teams.lua` | ~113 | Teams unread (cache + dock badge fallback) |
| `providers/outlook.lua` | ~104 | Outlook unread (OSA sync log parser) |
| `providers/messages.lua` | ~68 | Messages unread (Chrome JXA) |
| `scripts/refresh_attention.sh` | ~30 | Background launcher for node scripts |
| `scripts/slack_unread.js` | ~80 | Slack unread via CDP |
| `scripts/teams_unread.js` | ~133 | Teams unread via CDP |
| `scripts/calendar_ics.js` | ~100 | ICS parser using node-ical |


## Calendar helper (v2)

Hammerspoon has no calendar permission, so a small background app holds it.

| Piece | Where |
|---|---|
| Source | `helper/main.swift`, `helper/Info.plist` |
| Build, sign, install, restart | `helper/build.sh` (needs only the Xcode command line tools; ad-hoc signature, no Apple ID) |
| Built app | `~/Library/Application Support/GeekSpoons/GeekSpoonsHelper.app` (not in the repo) |
| LaunchAgent | `~/Library/LaunchAgents/com.geekspoons.helper.plist`, label `com.geekspoons.helper`, kept alive |
| Output | `~/Library/Application Support/GeekSpoons/calendar.json` |
| Log | `~/Library/Logs/GeekSpoons/helper.log` |

- It reads the Mac's calendar store (EventKit), work (Exchange) calendars only unless started with `--all-calendars`, and rewrites `calendar.json` when the calendar changes and once a minute.
- The JSON has the same shape as `scripts/calendar_ics.js` plus `availability` (`busy`, `free`, `tentative`, `oof`), `free`, `tentative`, `organizer`, `mine` and `people` (`count`, `accepted`, `declined`, `tentative`, `pending`, `names`). Events you declined and cancelled events are dropped. It sends all of today, then the next four days in full.
- `calendar.lua` uses the file when it is under three minutes old and falls back to the published feed (`CALENDAR_ICS_URL`) when it is missing, stale, or access was refused. `nextUp.provider` in `/api/status` is `eventkit` when the helper is the source.
- `board-core.js` leaves `free` events out of the agenda: they are holds, not meetings.
- Stop it: `launchctl bootout gui/$(id -u)/com.geekspoons.helper`. Remove it: also delete the LaunchAgent plist and the Application Support folder.
- macOS may ask for calendar access again after a rebuild, because the signature is ad-hoc.
- Double bookings (`B.agenda` in `board-core.js`): a meeting you accepted outranks a tentative one. `cur` is the accepted meeting among those in progress; `nxt` is the earliest start, accepted first among meetings starting within five minutes of it. The rest of the clash is in `curAlso` / `nxtAlso`. Brief shows it as a "Double booked" line with its own JOIN.
- Joined or not: `/api/status` → `idle.inCall` is true while any app holds the default microphone or the camera (`idle.lua`). `B.agenda` passes it on as `inCall` (undefined if the Mac does not report it) with `callSince`. Brief uses it: a scheduled meeting only gets the in-meeting layout when you are on a call. Not on a call, an accepted meeting under ten minutes old shows a late JOIN; a tentative or older one is treated as skipped, shown as "On now, not joined" with a JOIN. On a call with nothing scheduled shows the in-meeting layout counting up. The other boards ignore `inCall`.
- Home design: `BOARD_HOME` in `server.lua` is `neon` (since 2026-12-07; it was `brief`), so `/` serves Neon. Every design also answers at `/<id>`: `/neon`, `/brief`, `/next` (its skin at `/next?skin=holiday`).
- Converting a design to v2: all of the reactive logic is `B.stage(now)` in `board-core.js`. It sets `body[data-mode]` (`free`, `soon`, `live`, `eod`) and fills the stage ids listed above it in that file; a design supplies markup and CSS for those ids, calls `B.stage(now)` from `B.render`, and draws its own art from the `{ mode, ag, today }` it returns. Brief is the plainest example, Next the first converted theme. Designs not yet converted keep working unchanged.
- Shared pieces any design can use (all in `board-core.js`): the day at a glance in every mode (`#dDate #dCount #dBooked #dGap #dRows` and the strip in `#dayTrack` / `#dayHours`, filled by `B.stage`); weather in parts (`#wxTemp #wxCond #wxRain #wxFeels #wxWind #wxHum #wxHiLo`); `body.player-off` when Spotify is closed and `body.player-on` while it plays; and `.unreadable` on a `[data-sig]` whose app cannot be read.

- Design rule for themed boards: theme the presentation, not the data. A theme supplies materials, type, hardware and controls; the schedule stays a schedule, a meeting stays a meeting and labels stay plain. Do not rename data into the theme's vocabulary or draw it as a metaphor that has to be decoded, and do not add instruments that have no real reading behind them. A marine-electronics board (Helm) was built, broke this rule with a fish-finder chart, waypoints and engine gauges, and was removed.

## Calendar push to GeekSuite (helper)

The helper can send the next three days of the work calendar to a GeekSuite endpoint, so the tablet's note app knows what meeting is on. Source: `helper/push.swift`.

- **Off by default.** It sends only when the Mac's git-ignored `.env` has both `GEEKSUITE_CALENDAR_URL` (the full https endpoint) and `GEEKSUITE_CALENDAR_TOKEN`. With either missing nothing leaves the Mac, and `helper.log` says so in one line.
- **When:** on every calendar change and every three minutes. Each push replaces the server's view of the window, so a missed or repeated push is harmless; there is no queue and no faster retry.
- **Window:** start of today to start of the day three days out, local time.
- **Preview:** the exact payload is also written to `~/Library/Application Support/GeekSpoons/push-preview.json` (owner-only), whether or not sending is on.
- **Identity fields**, also present in `calendar.json`: `seriesId` (the series UUID for any occurrence of a recurring meeting; Exchange gives a moved or edited occurrence that UUID plus `/RID=<n>`, so the part before the slash is the series; null for a one-off), `occurrence` (the slot the occurrence originally had; it survives a move), `id` (`seriesId:occurrence` for a recurring meeting, so it does not change when the occurrence is edited; the item's own identifier plus start for a one-off), `detached`, and `seriesKey` (version 1: title in Unicode NFC, lowercased, whitespace runs collapsed and trimmed, then `|`, then the organiser's lowercased email; UTF-8, SHA-256, first 8 bytes as hex). `seriesKey` is a secondary grouping for a re-created series.
- **Who the owner is:** EventKit's `isCurrentUser` is not trustworthy on this Exchange account (it flags other people and never an organiser). The helper identifies the owner by address: `GEEKSPOONS_OWNER_EMAILS` in `.env` if set, otherwise the one address on at least 80% of events and at least 1.5 times the next. Declined-by-me, `mine`, `me`, `response` and the names list all use that.
- **Never pushed:** `joinURL`, and any link typed into the location field. Join links can carry a meeting id and passcode; they stay in `calendar.json` for the desk boards.
- **Rate:** at most one push every 30 seconds, however many calendar changes arrive.
- **Signing:** `build.sh` signs with a local certificate named `GeekSpoons Local` when the login keychain has one, and ad-hoc (with a warning) when it does not.
- **Push-only fields:** `response`, `calendar`, `location`, `organizer` with email, top-level `ownerEmails` and `seriesKeyVersion`, and `attendees` (name, email, status, `me`) in a fixed order (owner first, then by address) capped at 50 with `attendeesTruncated`.
- **Window rule:** events with `start < to` and `end > from`, with no cap on the count.
- **Refusals:** a 401, 400 or 413 is not retried for 30 minutes unless the token (401) or the events (400, 413) change; a 429 waits 15 minutes; a 5xx or no answer retries at the next tick.
- **Visible trouble:** `calendar.json` carries `sync` (`state`, `code`, `at`, `okAt`) and `calendar.lua` adds `helperDown` when the helper's file has gone stale. `board-core.js` shows `HELPER DOWN`, `SYNC <code>` or `SYNC FAILED` in place of `LINKED` on every design and sets `body.syncbad`.
- **Rebuilding the helper.** Since 2026-12-06 the login keychain holds a self-signed certificate named `GeekSpoons Local`, trusted for code signing only, and `build.sh` signs with it, so macOS should keep the calendar permission across rebuilds. If that certificate is ever missing, `build.sh` falls back to ad-hoc signing with a warning; macOS may then ask for calendar access again and the helper waits silently until someone clicks Allow, so rebuild with the owner at the Mac.
- The token is never logged. The shape was agreed with the server side; coordination now lives in the hive's Zulip (`#geeksuite > hammerspoon-calendar`), and the earlier channel file on `server` is archived. The push went live on 2026-12-06.

## Agents waiting on you (strip)

The Neon (home) and Brief boards show a strip under the top bar when an agent in the hive is waiting on the owner. It is absent when nothing is waiting, so its appearing is the signal. Spec for the bridge half and the contract this follows: `DOCS/TICKET-SPEC-bridge-waiting-signal.md` in the skills repo on `server` (sections 2.2 D and E).

| Piece | Where |
|---|---|
| Poller | `scripts/agents_status.js`: asks each machine's zulip-bridge (`GET /status`), prints one merged JSON object |
| Merge | `scripts/agents_merge.js`: pure function, decides ok / unknown per machine and orders the waits |
| Timer and cache | `agents.lua`: runs the poller every 15 s, keeps the last answer for at most 50 s |
| Endpoint | `GET /api/agents` (`server.lua`) |
| Strip | `board-core.js` ("agents waiting"), markup and CSS in `board-neon.html` and `board-brief.html` (`#agents`) |
| Tests | `node --test "scripts/test/*.test.js"` (stub bridges on loopback and the fixtures in `scripts/fixtures/agents/`) |

- **Off by default.** It runs only when `.env` has `AGENT_BRIDGES`, a comma-separated list of `<name>|<url>` or `<name>|<url>|<token file>`, for example `mac|http://127.0.0.1:<port>/status,server|http://<host>:<port>/status|~/.config/geekspoons/server-bridge.token`. Without it `/api/agents` answers `{"enabled":false}`, nothing is polled and the strip never shows. Changing `.env` needs a Hammerspoon reload (Hyper+R).
- **Live since 2026-12-07:** `mac` is the Mac's own bridge on loopback (status block in `~/.config/zulip/bridge.json`, no token), `server` is the bridge on `server` with its token in `~/.config/geekspoons/server-bridge.token` (mode 600, fetched over SSH). The bridge code is `clintgeek/ai-skills` at `747d94a` or later; its answer carries `"version": 1`.
- **Fixture instead of a bridge:** a `file:///...json` url is read from disk and its clock moved to now, so the strip can be seen before a bridge serves `/status`: `AGENT_BRIDGES=mac|file:///Users/<you>/.hammerspoon/scripts/fixtures/agents/bridge-waiting.json`. Going from fixture to real bridge is that one line.
- **Blind is not green.** A bridge that cannot be reached, answers with an error, sends something malformed, or whose answer is more than 90 s off the Mac's clock is `unknown`, and its waits are not shown. The strip then says `No word from <machine>`. If the poller itself stops producing answers, `/api/agents` returns `"data": null` and every machine is unknown; if the tablet cannot reach the Mac at all, a board that has seen the feature on says `No word from the Mac`.
- **The question is model output.** It is cleaned to one line of at most 140 characters by the merge and put on the page with `textContent` only. Never render it as HTML or markdown.
- **Tokens.** A bridge bound off loopback wants a bearer token. It lives in a mode-600 file named in `AGENT_BRIDGES`; the poller refuses a file others can read, sends the token to that bridge only, does not follow redirects, and never prints it. It is not in `/api/agents` and never reaches the tablet.
- **What the strip shows:** one wait at a time, holding still: the agent, `needs you` (the agent declared it is blocked) or `asked` (its reply merely ended in a question mark; drawn more quietly), the channel and topic or `direct message`, the question, and how long it has waited. Several waits take turns every 10 s with a `2 / 3` counter, declared first, then oldest first. A question too long for its space is cut off with an ellipsis; nothing scrolls.
- **ACK:** each wait has an `ACK` key at the end of the strip. Tapping it hides that wait on every board: the Mac keeps the ack (`agents.lua`, in `hs.settings`, pruned after 14 days) and `/api/agents` lists acked keys in `acked`. The key is machine, agent and message id, so a new message from the same agent shows again. `POST /api/action/agents_ack?key=<key>`. The `unknown` state has no ACK: it is not a wait.
- **`/api/agents` shape:** `{"enabled":true,"now":<Mac epoch secs>,"age":<secs since the poll>,"data":{"generated_at","machines":[{name,label,state,reason,agents,waiting,running,queued,detail}],"waits":[{machine,machineLabel,agent,display,paused,kind,question,channel,topic,direct,message_id,since}],"unknown":[names]}}`. `detail` says why a machine is unknown in the poller's own words (`timeout`, `refused`, `http 401`, `token file not mode 600`).
- **Another design can show it** by including the `#agents` element with the ids listed at the top of `board-core.js` and styling `body.agents-on`; designs without it are unaffected and do not poll.
- A wait clears only when the owner posts in that Zulip topic (the bridge's rule); the board cannot dismiss one.

