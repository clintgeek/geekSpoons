-- ptt.lua: Push-to-talk with a dead-man lease.
--
-- The dashboard's "release" is a network request, and network requests get
-- lost: the tablet sleeps, WiFi blips, the page reloads, the touch is
-- cancelled. Without a backstop any of those leaves the mic live with nobody
-- holding the button. So a press from the dashboard only grants a short lease.
-- The client renews it while the button is held, and when the renewals stop
-- the server re-mutes on its own.
--
-- LEASE_SECS is the worst-case time the mic stays open after the client
-- vanishes. It is deliberately a few renew intervals long (the client renews
-- every ~700ms): the lease timer and the HTTP server share Hammerspoon's main
-- thread, so a brief main-thread stall delays both, and a lease that is too
-- tight would cut the mic mid-sentence.
--
-- A hold from the local keyboard (init.lua's hotkey) takes no lease: its
-- key-up event arrives in-process and has no network to get lost in.

local ptt = {}

local mute = require("mute")
local meeting = require("meeting")

local LEASE_SECS = 2.5
local SETTINGS_ACTIVE = "ptt.active"

local held = false
local leaseTimer = nil

local function disarm()
    if leaseTimer then
        leaseTimer:stop()
        leaseTimer = nil
    end
end

-- End the hold: system mute first (the part that must not fail), then the
-- meeting app. Only ever called while a hold is active, so the meeting app is
-- told exactly once per hold.
local function release()
    disarm()
    held = false
    hs.settings.set(SETTINGS_ACTIVE, false)
    local muted = mute.stopTalk()
    local ok, err = pcall(meeting.stopTalk)
    if not ok then print("[ptt] meeting.stopTalk error: " .. tostring(err)) end
    return muted
end

local function arm()
    disarm()
    leaseTimer = hs.timer.doAfter(LEASE_SECS, function()
        leaseTimer = nil
        print("[ptt] lease expired without a release -- re-muting")
        release()
    end)
end

function ptt.isHeld()
    return held
end

-- Button pressed. Returns the mic's muted state (false = live).
-- noLease: true for a local keyboard hold (see the header).
-- A second start during a hold changes nothing except renewing a lease.
function ptt.start(noLease)
    if held then
        if leaseTimer then arm() end
        return false
    end
    held = true
    hs.settings.set(SETTINGS_ACTIVE, true)
    local muted = mute.startTalk()
    local ok, err = pcall(meeting.startTalk)
    if not ok then print("[ptt] meeting.startTalk error: " .. tostring(err)) end
    if not noLease then arm() end
    return muted
end

-- Heartbeat while held. Returns false if there is no lease to renew (it
-- expired, or Hammerspoon reloaded) so the client can drop its pressed state.
function ptt.renew()
    if not (held and leaseTimer) then return false end
    arm()
    return true
end

-- Button released. Returns the mic's muted state.
-- If the hold already ended (lease ran out), only the idempotent system mute
-- is applied.
function ptt.stop()
    if held then
        return release()
    end
    return mute.setMuted(true, false)
end

-- A config reload destroys the hold state. If one happened mid-hold, the mic
-- is live with nothing guarding it, so close it now.
if hs.settings.get(SETTINGS_ACTIVE) then
    hs.settings.set(SETTINGS_ACTIVE, false)
    print("[ptt] reloaded during a hold -- re-muting")
    mute.setMuted(true, false)
end

return ptt
