# Pocket board (Pixel 2 XL)

Status: spec v1, from Chef's design in #geekspoons > review (#1329–#1337).
Built on branch `pocket-board` (off `v2`). Not merged.

## What it is

A second display for the desk: Chef's old Pixel 2 XL, lying in **landscape**
on a stand by the keyboard, always on charge. It is one more board design,
`board-pocket.html`, served at `/pocket` and listed by `/api/boards` like the
others. It uses the same `/api/status` poll as the tablet, through the same
nginx. The phone holds no tokens and no accounts.

- **Opens by itself on the phone** (Chef, #1359): the home address `/` on a
  touch screen whose short side is under 480 CSS px goes to `/pocket`
  (`board-core.js`). The Fire (961×577 or more) stays on the home design. A
  design picked by name stays put, and `/?stay` keeps the home design.
- Page size: about **823×411 CSS px** (2880×1440 panel). Size in `vw`/`vh`,
  test at 823×411.
- The panel is OLED: anything static burns in. Burn-in rules are part of done.

## Screens, highest priority first

Exactly one screen shows at a time (`body[data-screen]`).

1. **LIVE** (round 2, Chef #1355, Server #1358: in a meeting the
   information is no use). Shown while on a call (mic live, camera in use,
   or an app in a call), and as a join prompt for an accepted meeting with a
   link from two minutes before it starts until Chef joins or it ends.
   - Top third: one full-width key: **JOIN** (with the meeting's title) when
     not in a call, **LEAVE** in one. LEAVE takes two taps: the first arms it
     for 3 s and turns it amber.
   - Bottom two thirds: MIC, PTT, CAMERA in one row, at their old dimness.
   - When the call ends, the board goes straight back to IDLE or PAGE. That
     meeting (by the helper's event id) does not bring LIVE back, even while
     it is still running on the calendar.
   - **LEAVE is not wired yet.** `meeting.lua` has no leave action; adding
     `leave_meeting` is a `.lua` change that waits for the hardening go. It
     is drafted on branch `pocket-leave` (Meet's Leave button; Teams
     Cmd+Shift+H; Zoom Cmd+W to its own dialog; nothing for Slack or Webex,
     whose keys could start a call). Until then a confirmed LEAVE says
     "LEAVE is not wired on the Mac yet".
   - The whole layout shifts a few pixels each minute.
2. **PAGE**: an agent is waiting on Chef. One card per wait: who, what (the
   question, cut off with an ellipsis, never scrolled), where and how long.
   Each card's headline is `#channel > topic`, large and bold; who is
   waiting and what they want sit under it. Each card has an ACK button that goes through the existing `agents_ack`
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
     `navigator.getBattery()`); the meeting block (below).
   - Right: unread counts for Teams, Slack, Outlook and Messages; agents
     waiting (count and the first item); weather; what's playing.
   - Health: `HELPER DOWN` (and the other calendar sync faults the core
     already reports), `STALE` when the last good status is over 10 s old,
     and later `degraded` once `/api/status` carries it.

Order: LIVE, then a GLANCE Chef has asked for (its 20 s), then PAGE, then
IDLE. A tap on a PAGE card's background (not ACK) opens GLANCE too, so the
sheet is reachable while agents wait. A wait arriving during LIVE shows only
as the badge.

### GLANCE meeting block (Chef, #1338)

As much as fits, in this order; rows are dropped from the bottom when space
runs out, and empty rows take no space. The meeting is the one running, or
else the next one.

1. Title.
2. Start – end, and how long until it starts (`now, N min left` if running).
3. Where: the kind of join link (Teams, Zoom, Meet, Webex) or `No meeting
   link`. The link itself is never shown. Rooms are not shown: the calendar
   data does not carry a location (see missing fields).
4. Organizer (`Organized by you` for Chef's own).
5. Attendee count and Chef's response: `yours`, `you: tentative` (amber) or
   `you: accepted`. The response is read from the event's availability, so
   an unanswered invite Exchange marks busy reads as accepted.
6. The meeting after that: start time and title.

Only fields the calendar helper already writes are used (`title`, `start`,
`end`, `meeting`, `meetingType`, `organizer`, `mine`, `people.count`,
`tentative`). With the ICS fallback, rows 4 and 5 are absent.

## The particle clock (IDLE)

- HH:MM drawn by a few thousand particles on black. Each minute they scatter
  and re-form into the new time somewhere else on the screen; the new spot is
  never the same as the last.
- Particles always drift a little, so no pixel is held lit.
- Next meeting: from 10 minutes out the colour warms from cool to amber; in
  the last minute it pulses gently. With nothing coming it stays cool.
- Average brightness about 5% of full panel light (measured 5.5% at
  823×411), capped at 15%.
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
