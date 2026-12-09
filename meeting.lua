-- meeting.lua: in-meeting controls (mic sync, push-to-talk, camera toggle)
-- across Google Meet, Zoom, Slack huddles, Webex and Teams.
local meeting = {}

local taskguard = require("taskguard")

local CHROME_BUNDLE_ID = "com.google.Chrome"

-- Mic: the system-level mute in mute.lua is the source of truth.
--
-- Native meeting apps only offer a mute *toggle* shortcut, and nothing here can
-- read their current state. Sending that toggle on every mute/unmute/PTT edge
-- meant one missed or doubled press left the app inverted -- muted in the app
-- while the dashboard said LIVE, or the other way round -- with no way to
-- notice. So by default no mic keystrokes go to native apps at all: leave the
-- app unmuted and let the system mute do the work. Google Meet is the
-- exception because its tab can be asked for a specific state (idempotent).
--
-- The cost: Teams/Zoom/Slack show you as unmuted while the system mic is
-- muted, and if the *app* mutes you (e.g. on joining a large meeting) the
-- dashboard can't fix that for you. Set this to true to get the old
-- keystroke behaviour back.
local SEND_NATIVE_MUTE_KEYS = false

-- Native meeting apps, in camera-fallback order.
--
-- Apps are identified by bundle ID, never by name. hs.application.get()
-- searches by name with exact=false, and on a miss it falls through to
-- hs.window.find(), which calls allWindows() on every running app -- a
-- synchronous Accessibility IPC round-trip each, ~1.5s in total on this
-- machine. applicationsForBundleID() never sweeps.
--
-- callTitle: a window-title pattern that means "this app is in a call right
-- now". Apps that have one are only picked when it matches. Teams has no
-- reliable tell and is running all day, so it goes last: it used to sit ahead
-- of Slack, which sent a Slack huddle's keystrokes to an idle Teams.
local NATIVE_APPS = {
    { label = "Zoom",   camMods = {"cmd", "shift"}, camKey = "V",
      muteMods = {"cmd", "shift"}, muteKey = "A",
      -- Cmd+W only opens Zoom's own "Leave meeting?" dialog; it is answered
      -- on the Mac (Return there could mean "End for all" for a host).
      leaveMods = {"cmd"}, leaveKey = "W", leaveNote = "confirm Leave on the Mac",
      bundleIDs = {"us.zoom.xos"}, callTitle = "Zoom Meeting" },
    { label = "Slack",  camMods = {"cmd", "shift"}, camKey = "V",
      muteMods = {"cmd", "shift"}, muteKey = "space",
      bundleIDs = {"com.tinyspeck.slackmacgap"}, callTitle = "[Hh]uddle" },
    { label = "Webex",  camMods = {"cmd", "shift"}, camKey = "V",
      muteMods = {"cmd", "shift"}, muteKey = "M",
      bundleIDs = {"Cisco-Systems.Spark", "com.webex.meetingmanager"} },
    { label = "Teams",  camMods = {"cmd", "shift"}, camKey = "O",
      muteMods = {"cmd", "shift"}, muteKey = "M",
      leaveMods = {"cmd", "shift"}, leaveKey = "H",
      bundleIDs = {"com.microsoft.teams2", "com.microsoft.teams"} },
}

local function isChromeRunning()
    local app = hs.application.applicationsForBundleID(CHROME_BUNDLE_ID)[1]
    return app ~= nil and app:isRunning()
end

local function findRunning(bundleIDs)
    for _, id in ipairs(bundleIDs) do
        local app = hs.application.applicationsForBundleID(id)[1]
        if app and app:isRunning() then return app end
    end
    return nil
end

local function entryForBundleID(id)
    if not id then return nil end
    for _, entry in ipairs(NATIVE_APPS) do
        for _, candidate in ipairs(entry.bundleIDs) do
            if candidate == id then return entry end
        end
    end
    return nil
end

-- The frontmost app, if it is a native meeting app. If you are looking at it,
-- that is the meeting you mean.
local function frontNativeApp()
    local front = hs.application.frontmostApplication()
    if not front then return nil end
    local entry = entryForBundleID(front:bundleID())
    if entry then return entry, front end
    return nil
end

-- One Accessibility call against one app, and only on a button press.
local function hasWindowTitled(app, pattern)
    local ok, wins = pcall(function() return app:allWindows() end)
    if not ok or not wins then return false end
    for _, w in ipairs(wins) do
        local title = w:title() or ""
        if title:find(pattern) then return true end
    end
    return false
end

-- Choose which native app a meeting keystroke should go to when none is
-- frontmost. macOS won't say which process owns the camera, so in order:
--   1. an app whose windows say it is in a call (Zoom, Slack);
--   2. a running app we can't tell either way about (Webex, then Teams);
--   3. a running app whose call window we didn't find -- better than nothing.
local function pickNativeApp()
    local undetected = nil
    local unknown = nil
    for _, entry in ipairs(NATIVE_APPS) do
        local app = findRunning(entry.bundleIDs)
        if app then
            if entry.callTitle then
                if hasWindowTitled(app, entry.callTitle) then return entry, app end
                if not undetected then undetected = { entry, app } end
            elseif not unknown then
                unknown = { entry, app }
            end
        end
    end
    local pick = unknown or undetected
    if pick then return pick[1], pick[2] end
    return nil
end

-- Google Meet -----------------------------------------------------------------
--
-- Actions run inside the Meet call tab via Chrome JXA, no focus needed:
--   "toggle_mic" / "toggle_cam": flip the current state
--   "mute" / "unmute":           ensure a specific mic state (idempotent)
--
-- Tab URLs are fetched one Apple Event per window (tabs.url()), not one per
-- tab, so the lookup doesn't scale with how many tabs are open.
local MEET_SCRIPT = [==[
(function() {
    var chrome = Application("Google Chrome");
    if (!chrome.running()) return "not_running";

    var wins = chrome.windows();
    var targetTab = null;
    for (var i = 0; i < wins.length && !targetTab; i++) {
        var urls;
        try { urls = wins[i].tabs.url(); } catch (e) { continue; }
        for (var j = 0; j < urls.length; j++) {
            var u = urls[j];
            if (u && /^https?:\/\/meet\.google\.com\/[a-z0-9_-]{3,}/i.test(u) &&
                !/^https?:\/\/meet\.google\.com\/(landing|about)/i.test(u)) {
                targetTab = wins[i].tabs[j];
                break;
            }
        }
    }
    if (!targetTab) return "not_found";

    var fn = function(act) {
        var closeBtn = document.querySelector("[role=dialog] button[aria-label=Close]");
        if (closeBtn) closeBtn.click();

        function getMic() {
            return document.querySelector("button[jsname=hw0c9]") ||
                   document.querySelector("button[data-is-muted][aria-label*='microphone' i]") ||
                   document.querySelector("button[data-is-muted][aria-label*='mic' i]") ||
                   document.querySelector("button[aria-label*='microphone' i]") ||
                   document.querySelector("button[data-tooltip*='⌘ + d' i], button[data-tooltip*='ctrl + d' i]");
        }
        function getCam() {
            return document.querySelector("button[jsname=psRWwc]") ||
                   document.querySelector("button[data-is-muted][aria-label*='camera' i]") ||
                   document.querySelector("button[aria-label*='camera' i]") ||
                   document.querySelector("button[data-tooltip*='⌘ + e' i], button[data-tooltip*='ctrl + e' i]");
        }
        function micMuted(b) {
            return b.getAttribute("data-is-muted") === "true" ||
                   (b.getAttribute("aria-label") || "").toLowerCase().indexOf("turn on microphone") !== -1;
        }

        if (act === "toggle_mic") {
            var b = getMic();
            if (b) { b.click(); return "toggled"; }
            return "no_btn";
        }
        if (act === "unmute") {
            var b = getMic();
            if (!b) return "no_btn";
            if (micMuted(b)) { b.click(); return "unmuted"; }
            return "already_unmuted";
        }
        if (act === "mute") {
            var b = getMic();
            if (!b) return "no_btn";
            if (!micMuted(b)) { b.click(); return "muted"; }
            return "already_muted";
        }
        if (act === "leave") {
            var b = document.querySelector("button[jsname=CQylAd]") ||
                    document.querySelector("button[aria-label*='leave call' i]");
            if (b) { b.click(); return "left"; }
            return "no_btn";
        }
        if (act === "toggle_cam") {
            var b = getCam();
            if (b) { b.click(); return "toggled"; }
            return "no_btn";
        }
        return "unknown";
    };

    var code = "(" + fn.toString() + ")('__ACTION__')";
    return chrome.execute(targetTab, {javascript: code});
})()
]==]

local MEET_ACTIONS = { toggle_mic = true, toggle_cam = true, mute = true, unmute = true, leave = true }
local MEET_SUCCESS = {
    toggled = true, muted = true, unmuted = true, left = true,
    already_muted = true, already_unmuted = true,
}
-- Absolute mic states: a newer one makes an older, not-yet-started one moot.
local MEET_ABSOLUTE = { mute = true, unmute = true }

-- Meet actions run in an osascript subprocess, one at a time, in order.
--
-- They used to run synchronously (hs.osascript.javascript) inside the HTTP
-- handler. Every dashboard request is served on Hammerspoon's main thread, so
-- each mic press blocked the whole server for the length of the Chrome
-- round-trip. Running them as tasks fixes that, but two tasks in flight could
-- land out of order -- a quick PTT press/release finishing as mute-then-unmute
-- -- hence the queue.
local runJXA = taskguard.new(10)
local queue = {}

local function pump()
    local job = queue[1]
    if not job then return end
    local script = MEET_SCRIPT:gsub("__ACTION__", function() return job.action end)
    local started = runJXA("/usr/bin/osascript", { "-l", "JavaScript", "-e", script },
        function(exitCode, stdOut)
            local res = (stdOut or ""):gsub("%s+$", "")
            local success = (exitCode == 0) and (MEET_SUCCESS[res] == true)
            if job.onDone then
                local ok, err = pcall(job.onDone, success)
                if not ok then print("[meeting] callback error: " .. tostring(err)) end
            end
            pump()
        end)
    if started then table.remove(queue, 1) end
end

-- runMeet(action, onDone): onDone(success) is called once, with false when
-- there is no Chrome, no Meet tab, or no matching button.
local function runMeet(action, onDone)
    if not MEET_ACTIONS[action] or not isChromeRunning() then
        if onDone then onDone(false) end
        return
    end
    if MEET_ABSOLUTE[action] then
        for i = #queue, 1, -1 do
            if MEET_ABSOLUTE[queue[i].action] then table.remove(queue, i) end
        end
    end
    table.insert(queue, { action = action, onDone = onDone })
    pump()
end

-- Mic -------------------------------------------------------------------------

local function sendMuteKey(entry, app)
    hs.eventtap.keyStroke(entry.muteMods, entry.muteKey, 0, app)
end

-- isMuted: true/false for a specific state, nil to toggle.
local function setMeetingMute(isMuted)
    if SEND_NATIVE_MUTE_KEYS then
        local entry, app = frontNativeApp()
        if entry then
            sendMuteKey(entry, app)
            return
        end
    end

    local action = (isMuted == true and "mute") or (isMuted == false and "unmute") or "toggle_mic"
    runMeet(action, function(success)
        if success or not SEND_NATIVE_MUTE_KEYS then return end
        local entry, app = pickNativeApp()
        if entry then sendMuteKey(entry, app) end
    end)
end

-- Follow a mute change made elsewhere (dashboard, hotkey).
function meeting.toggleMute(isMuted)
    setMeetingMute(isMuted)
end

-- Follow a mute change from the Jabra puck. Only Meet needs telling: native
-- UC apps receive the puck's HID mute event themselves.
function meeting.syncMeetMute(isMuted)
    runMeet(isMuted and "mute" or "unmute")
end

-- Push to talk: pressed (unmute) / released (mute)
function meeting.startTalk()
    setMeetingMute(false)
end

function meeting.stopTalk()
    setMeetingMute(true)
end

-- Camera ----------------------------------------------------------------------

-- Where the last camera toggle went: { meet = true } or { bundleID = "..." }.
-- While the camera is in use, the next press goes back there first, so "off"
-- reaches the app "on" reached even after focus or the call window changed
-- (Chef #1496: on worked, off said "No meeting app detected").
local lastCam = nil

local function cameraInUse()
    local ok, status = pcall(function() return require("camera").getStatus() end)
    return ok and status and status.inUse == true
end

local function camLog(msg)
    print("[meeting] camera: " .. msg)
end

local function sendCamKey(entry, app, how)
    hs.eventtap.keyStroke(entry.camMods, entry.camKey, 0, app)
    lastCam = { bundleID = app:bundleID() }
    camLog(entry.label .. " (" .. how .. ")")
    hs.alert.show("📹 " .. entry.label .. " Camera Toggled", 1)
end

-- The remembered native app, if the camera is on and that app still runs.
-- A press with the camera off forgets it, so an old call can't steer a new one.
local function rememberedNativeApp()
    if not cameraInUse() then lastCam = nil end
    if not (lastCam and lastCam.bundleID) then return nil end
    local entry = entryForBundleID(lastCam.bundleID)
    local app = entry and findRunning({ lastCam.bundleID })
    if entry and app then return entry, app end
    return nil
end

-- There is no system-level camera switch, so this one does have to go to the
-- app: the frontmost meeting app, else (camera on) the app the last toggle
-- went to, else a Meet call tab, else the best guess from pickNativeApp().
function meeting.toggleCamera()
    local entry, app = frontNativeApp()
    if entry then
        sendCamKey(entry, app, "frontmost")
        return
    end

    entry, app = rememberedNativeApp()
    if entry then
        sendCamKey(entry, app, "same app as last toggle")
        return
    end

    runMeet("toggle_cam", function(success)
        if success then
            lastCam = { meet = true }
            camLog("Google Meet")
            hs.alert.show("📹 Google Meet Camera Toggled", 1)
            return
        end
        local e, a = pickNativeApp()
        if not e then
            local front = hs.application.frontmostApplication()
            camLog("nothing found (Meet failed; front=" .. tostring(front and front:bundleID())
                .. "; last=" .. tostring(lastCam and (lastCam.bundleID or "meet")) .. ")")
            hs.alert.show("📹 No meeting app detected", 1)
            return
        end
        sendCamKey(e, a, "best guess")
    end)
end

-- Leave -----------------------------------------------------------------------
--
-- The Pocket board's LEAVE key. A Meet call tab first (its own Leave button),
-- else a native app that is in a call: the frontmost one, else one whose
-- window says it is in a call, else Teams (its hang-up key does nothing
-- outside a call). Slack has no safe key: its hang-up shortcut starts a
-- huddle when there is none, so Slack and Webex are left alone.

local function canLeave(entry, app)
    if not (entry and app and entry.leaveKey) then return false end
    return entry.callTitle == nil or hasWindowTitled(app, entry.callTitle)
end

local function pickLeaveApp()
    local entry, app = frontNativeApp()
    if canLeave(entry, app) then return entry, app end
    for _, e in ipairs(NATIVE_APPS) do
        if e.leaveKey and e.callTitle then
            local a = findRunning(e.bundleIDs)
            if a and hasWindowTitled(a, e.callTitle) then return e, a end
        end
    end
    for _, e in ipairs(NATIVE_APPS) do
        if e.leaveKey and not e.callTitle then
            local a = findRunning(e.bundleIDs)
            if a then return e, a end
        end
    end
    return nil
end

function meeting.leave()
    runMeet("leave", function(success)
        if success then
            hs.alert.show("📞 Left Google Meet", 1)
            return
        end
        local entry, app = pickLeaveApp()
        if not entry then
            hs.alert.show("📞 No call to leave", 1)
            return
        end
        hs.eventtap.keyStroke(entry.leaveMods, entry.leaveKey, 0, app)
        hs.alert.show("📞 " .. entry.label .. ": leave" .. (entry.leaveNote and (" (" .. entry.leaveNote .. ")") or ""), 2)
    end)
end

return meeting
