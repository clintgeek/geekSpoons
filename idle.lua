-- idle.lua: decides whether the dashboard may switch to its clock face.
--
-- The clock is only allowed when nothing on the board needs looking at and
-- nobody is at the Mac to look. This module answers the Mac's half of that;
-- the dashboard adds its own (no recent touch, no meeting about to start).
--
-- getStatus() returns { ok = bool, blockers = {...} }. The blockers are the
-- reasons the clock is being held back, there so the answer to "why won't it
-- show the clock?" is one curl away.

local idle = {}

local ptt = require("ptt")
local camera = require("camera")
local attention = require("attention")

-- How long the Mac's keyboard and mouse must be untouched before the board is
-- considered unattended. Locking the screen or letting it sleep counts at once.
local MAC_IDLE_SECS = 180

local locked = false
local asleep = false

-- Held on the module table so the watcher isn't garbage collected.
idle._watcher = hs.caffeinate.watcher.new(function(event)
    local w = hs.caffeinate.watcher
    if event == w.screensDidLock then locked = true
    elseif event == w.screensDidUnlock then locked = false
    elseif event == w.screensDidSleep then asleep = true
    elseif event == w.screensDidWake then asleep = false
    end
end)
idle._watcher:start()

function idle.getStatus()
    local blockers = {}

    if ptt.isHeld() then
        table.insert(blockers, "push-to-talk held")
    end

    local cam = camera.getStatus()
    if cam and cam.inUse then
        table.insert(blockers, "camera in use")
    end

    -- Some app is capturing audio, i.e. you are on a call. True whether or
    -- not the mic is muted, since muting doesn't stop the capture.
    local input = hs.audiodevice.defaultInputDevice()
    local micBusy = input and input:inUse() or false
    if micBusy then
        table.insert(blockers, "mic in use")
    end

    for appId, info in pairs(attention.getStatus()) do
        if type(info) == "table" and info.severity == "urgent" then
            table.insert(blockers, "urgent: " .. tostring(appId))
        end
    end

    if not (locked or asleep) and hs.host.idleTime() < MAC_IDLE_SECS then
        table.insert(blockers, "mac in use")
    end

    -- inCall: an app is capturing the mic or the camera. The calendar says
    -- what is scheduled; this says whether you actually joined.
    return { ok = (#blockers == 0), blockers = blockers, inCall = (micBusy or (cam and cam.inUse)) and true or false }
end

return idle
