# Pocket board (Pixel 2 XL)

Status: spec v1, from Chef's design in #geekspoons > review (#1329–#1337).
Built on branch `pocket-board` (off `v2`). Not merged.

## What it is

A second display for the desk: Chef's old Pixel 2 XL, lying in **landscape**
on a stand by the keyboard, always on charge. It is one more board design,
`board-pocket.html`, served at `/pocket` and listed by `/api/boards` like the
others. It uses the same `/api/status` poll as the tablet, through the same
nginx. The phone holds no tokens and no accounts.

- Page size: about **823×411 CSS px** (2880×1440 panel). Size in `vw`/`vh`,
  test at 823×411.
- The panel is OLED: anything static burns in. Burn-in rules are part of done.

## Screens, highest priority first

Exactly one screen shows at a time (`body[data-screen]`).

1. **LIVE**: the mic is live, the camera is in use, or a calendar event is
   running now.
   - Three big buttons in a row: MIC, PTT (push to talk), CAMERA. Each acts
     on one tap (PTT acts while held, as on every board).
   - Time left in the meeting (counts up on a call with nothing scheduled).
   - A small count badge when agents are waiting.
   - The whole layout shifts a few pixels each minute.
2. **PAGE**: an agent is waiting on Chef. One card per wait: who, what (the
   question, cut off with an ellipsis, never scrolled), where and how long.
   Each card has an ACK button that goes through the existing `agents_ack`
   path, exactly as the strip on the other boards does.
3. **IDLE**: chosen by URL.
   - `?idle=clock` (default): the particle clock.
   - `?idle=black`: pure black.
   - From **22:00 to 07:00**, black whatever the URL says.
4. **GLANCE**: a tap anywhere on IDLE (either mode, night included) shows a
   status sheet for **20 seconds**, then IDLE again. Each further tap restarts
   the 20 seconds.
   - Two columns plus a control row (MIC, PTT, CAMERA) along the bottom.
   - Left: time and date; the phone's battery and charging state (from
     `navigator.getBattery()`); next meeting (start time, how long until,
     title).
   - Right: unread counts for Teams, Slack, Outlook and Messages; agents
     waiting (count and the first item); weather; what's playing.
   - Health: `HELPER DOWN` (and the other calendar sync faults the core
     already reports), `STALE` when the last good status is over 10 s old,
     and later `degraded` once `/api/status` carries it.

Order: LIVE, then a GLANCE Chef has asked for (its 20 s), then PAGE, then
IDLE. A tap on a PAGE card's background (not ACK) opens GLANCE too, so the
sheet is reachable while agents wait. A wait arriving during LIVE shows only
as the badge.

## The particle clock (IDLE)

- HH:MM drawn by a few thousand particles on black. Each minute they scatter
  and re-form into the new time somewhere else on the screen; the new spot is
  never the same as the last.
- Particles always drift a little, so no pixel is held lit.
- Next meeting: from 10 minutes out the colour warms from cool to amber; in
  the last minute it pulses gently. With nothing coming it stays cool.
- Average brightness capped at about 15% of full white.
- Canvas at 30 fps, at 2× pixel density (not the phone's 3.5×). Paused while
  `document.hidden`.
- Selected by `?clock=particles` (the default), so other renderers can be
  added later.

## Rules it keeps

- MIC, PTT and CAMERA work exactly as on every other board: they are the
  core's `#mic`, `#talk`, `#cam` keys, not copies.
- Red means mic live, nothing else.
- Model output (agent questions, meeting titles) goes in as text, never markup.
- The phone does **not** report its battery to the Mac: `/api/status` has one
  `tablet` slot, and the Fire's reading must not be overwritten. The board
  opts out with `<html data-battery-report="off">` and shows its own battery
  locally.

## Fixtures (testing without the Mac)

`?fixture=<name>` replaces every request the page makes with canned data and
swallows every action, so nothing reaches the Mac and no control is ever
pressed for real. Names: `idle`, `idle-soon`, `idle-1min`, `glance`, `live`,
`live-call`, `page`, `night`, `stale`. The fixture calendar is invented.

## Done means

- Checked at 823×411 in desktop Chrome on every screen, from fixtures only.
- MIC, PTT and CAMERA never pressed or posted during testing.
- Reported: commit, which `/api/status` fields exist and which are missing,
  screenshots from fixtures.
- Then Chef on the real phone: screen changes, GLANCE timeout, and the phone
  warm at most after an hour of IDLE.

## Out of scope

Recording, sound, logins, charge-capping (the smart plug does that).
