-- mute.lua: Microphone mute controller with a brief HUD flash on change
-- Mutes ALL system input devices using hardware input muting
-- (setInputMuted) which actually silences the mic, unlike input volume = 0
-- which some USB audio devices (e.g., Plugable Audio) ignore.
-- Also sets input volume to 0 as a backup for devices that don't support
-- hardware muting.

local mute = {}

local flashCanvas = nil      -- brief transition HUD (top center, 2s)
local DEFAULT_INPUT_VOLUME = 73  -- restored when no saved volume exists
local FLASH_DISPLAY_SECS = 2.0   -- how long the transition flash stays visible

-- Mute state has to outlive a config reload. Saving any .lua file live-reloads
-- Hammerspoon, which used to reset both of these: unmuting afterwards restored
-- every device to DEFAULT_INPUT_VOLUME instead of its real prior level, and the
-- device watcher below stopped re-muting newly connected mics because it
-- believed the mic wasn't muted.
local SETTINGS_VOLUMES = "mute.savedInputVolumes"
local SETTINGS_STATE = "mute.mutedState"
local JABRA_HID_BIN = hs.configdir .. "/scripts/jabra_bridge"

local savedInputVolumes = hs.settings.get(SETTINGS_VOLUMES) or {}  -- device UID → volume
local suppressWatcherUntil = 0  -- ignore CoreAudio callbacks triggered by our own writes
local watchedInputDev = nil     -- retained reference for per-device CoreAudio watcher
local jabraTask = nil
local jabraStdoutBuf = ""
local onPuckToggleCallback = nil

function mute.setOnPuckToggle(cb)
    onPuckToggleCallback = cb
end

local function sendJabraLed(isMuted)
    if jabraTask and jabraTask:isRunning() then
        jabraTask:setInput(isMuted and "MUTE 1\n" or "MUTE 0\n")
    end
end

local function persistVolumes()
    hs.settings.set(SETTINGS_VOLUMES, savedInputVolumes)
end

-- Brief flash HUD at top center (shown on mute/unmute transitions)
local function showFlashHUD(isMuted)
    if flashCanvas then
        flashCanvas:delete()
        flashCanvas = nil
    end

    local mainScreen = hs.screen.mainScreen()
    local frame = mainScreen:frame()

    local width = 300
    local height = 65
    local x = frame.x + (frame.w - width) / 2
    local y = frame.y + 40

    flashCanvas = hs.canvas.new({x = x, y = y, w = width, h = height})

    local bgColor = isMuted and {red = 0.88, green = 0.18, blue = 0.18, alpha = 0.92}
                           or {red = 0.18, green = 0.78, blue = 0.38, alpha = 0.92}
    local textStr = isMuted and "🎙️ MIC MUTED" or "🎙️ MIC LIVE"

    flashCanvas[1] = {
        type = "rectangle",
        action = "fill",
        fillColor = bgColor,
        roundedRectRadii = {xRadius = 14, yRadius = 14}
    }
    flashCanvas[2] = {
        type = "text",
        text = textStr,
        textColor = {white = 1.0, alpha = 1.0},
        textSize = 20,
        textFont = ".AppleSystemUIFontBold",
        textAlignment = "center",
        frame = {x = 0, y = 18, w = width, h = height}
    }

    flashCanvas:level(hs.canvas.windowLevels.overlay)
    flashCanvas:show()

    hs.timer.doAfter(FLASH_DISPLAY_SECS, function()
        if flashCanvas then
            flashCanvas:delete()
            flashCanvas = nil
        end
    end)
end

-- Intended mute state. Tracked so the device watcher below can re-apply
-- muting when a new input device appears (e.g. AirPods connecting) while
-- muted — otherwise the new device's mic would be live. Restored across
-- reloads so a reload while muted doesn't silently disarm the watcher.
local mutedState = hs.settings.get(SETTINGS_STATE) or false

local function setMutedState(state)
    mutedState = state
    hs.settings.set(SETTINGS_STATE, state)
end

-- There is deliberately no persistent on-screen indicator: muted is the
-- resting state, and the tablet board and the Jabra LED already show it.
local function applyMuteVisuals(isMuted, withFlash)
    sendJabraLed(isMuted)
    if withFlash then
        hs.timer.doAfter(0, function() showFlashHUD(isMuted) end)
    end
end

-- Mute ALL input devices using hardware muting (setInputMuted) when supported,
-- falling back to input volume = 0 only for devices without hardware muting.
local function muteAllInputs()
    setMutedState(true)
    suppressWatcherUntil = hs.timer.secondsSinceEpoch() + 0.3
    savedInputVolumes = {}
    for _, dev in ipairs(hs.audiodevice.allInputDevices()) do
        if dev:inputMuted() ~= nil then
            dev:setInputMuted(true)
        else
            local vol = dev:inputVolume() or 0
            if vol > 0 then
                savedInputVolumes[dev:uid() or dev:name()] = vol
            end
            dev:setInputVolume(0)
        end
    end
    persistVolumes()
end

-- Unmute ALL input devices using hardware unmute, restoring volume only for
-- devices that used the volume = 0 fallback (or were left at 0 by an older version).
local function unmuteAllInputs()
    setMutedState(false)
    suppressWatcherUntil = hs.timer.secondsSinceEpoch() + 0.3
    for _, dev in ipairs(hs.audiodevice.allInputDevices()) do
        if dev:inputMuted() ~= nil then
            dev:setInputMuted(false)
            if (dev:inputVolume() or 0) == 0 then
                local key = dev:uid() or dev:name()
                local restoreVol = savedInputVolumes[key]
                if not restoreVol or restoreVol < 10 then restoreVol = DEFAULT_INPUT_VOLUME end
                dev:setInputVolume(restoreVol)
            end
        else
            local key = dev:uid() or dev:name()
            local restoreVol = savedInputVolumes[key] or DEFAULT_INPUT_VOLUME
            dev:setInputVolume(restoreVol)
        end
    end
end

function mute.isMuted()
    local dev = hs.audiodevice.defaultInputDevice()
    if dev then
        local inputMuted = dev:inputMuted()
        if inputMuted ~= nil then return inputMuted end
        local vol = dev:inputVolume()
        return vol ~= nil and vol == 0
    end
    return mutedState
end

function mute.setMuted(targetMuted, withFlash)
    local cur = mute.isMuted()
    if cur == targetMuted then return cur end
    if targetMuted then
        muteAllInputs()
    else
        unmuteAllInputs()
    end
    applyMuteVisuals(targetMuted, withFlash ~= false)
    return targetMuted
end

function mute.toggleMute()
    return mute.setMuted(not mute.isMuted(), true)
end

-- Push to Talk support
function mute.startTalk()
    unmuteAllInputs()
    applyMuteVisuals(false, true)
    return false
end

function mute.stopTalk()
    muteAllInputs()
    applyMuteVisuals(true, true)
    return true
end

-- Re-apply muting to all inputs without resetting saved volumes.
-- New devices get their volume saved (if not already known) so unmute
-- can restore them properly.
local function reapplyMute()
    suppressWatcherUntil = hs.timer.secondsSinceEpoch() + 0.3
    for _, dev in ipairs(hs.audiodevice.allInputDevices()) do
        if dev:inputMuted() ~= nil then
            dev:setInputMuted(true)
        else
            local key = dev:uid() or dev:name()
            local vol = dev:inputVolume() or 0
            if vol > 0 and savedInputVolumes[key] == nil then
                savedInputVolumes[key] = vol
            end
            dev:setInputVolume(0)
        end
    end
    persistVolumes()
end

-- Per-device CoreAudio watcher: syncs tablet state and Jabra LED
-- when an external app (Teams, System Settings, etc.) changes input mute/volume.
local function attachInputWatcher()
    if watchedInputDev then
        pcall(function() watchedInputDev:watcherStop() end)
        watchedInputDev = nil
    end
    local dev = hs.audiodevice.defaultInputDevice()
    if not dev then return end

    watchedInputDev = dev
    dev:watcherCallback(function(devUid, event)
        if hs.timer.secondsSinceEpoch() < suppressWatcherUntil then return end
        if event ~= "mute" and event ~= "volm" then return end

        local cur = hs.audiodevice.defaultInputDevice()
        if not cur then return end

        -- If an external app cleared hardware mute while inputVolume was left at 0
        -- from an earlier muteAllInputs(), restore the input volume so the mic works.
        if event == "mute" and cur:inputMuted() == false and (cur:inputVolume() or 0) == 0 then
            local key = cur:uid() or cur:name()
            local restoreVol = savedInputVolumes[key] or DEFAULT_INPUT_VOLUME
            suppressWatcherUntil = hs.timer.secondsSinceEpoch() + 0.3
            cur:setInputVolume(restoreVol)
        end

        local nowMuted = mute.isMuted()
        if nowMuted ~= mutedState then
            setMutedState(nowMuted)
            applyMuteVisuals(nowMuted, false)
        end
    end)
    dev:watcherStart()
end

-- Watch for audio device changes: if a device is added or the default
-- input switches while muted, mute the new device too. Without this, a
-- newly connected mic (e.g. AirPods) would be live while the UI says muted.
hs.audiodevice.watcher.setCallback(function(event)
    if event == "dIn " or event == "dev#" then
        hs.timer.doAfter(0.5, function()
            attachInputWatcher()
            if mutedState then reapplyMute() end
            sendJabraLed(mute.isMuted())
        end)
    end
end)
hs.audiodevice.watcher.start()

-- Jabra USB HID bridge: listens for the puck's physical mute button (0x0B/0x2F)
-- and drives the puck's Mute LED (0x08/0x09) so tablet, Mac HUD, and puck stay synced.
local function handleJabraLine(line)
    if line == "JABRA_MUTE 1" or line == "JABRA_MUTE 0" then
        local targetMuted = (line == "JABRA_MUTE 1")
        if mute.isMuted() ~= targetMuted then
            mute.setMuted(targetMuted, true)
            if onPuckToggleCallback then
                onPuckToggleCallback(targetMuted)
            end
        end
    elseif line == "MUTE_PRESSED" then
        local nowMuted = mute.toggleMute()
        if onPuckToggleCallback then
            onPuckToggleCallback(nowMuted)
        end
    elseif line:match("^CONNECTED ") then
        sendJabraLed(mute.isMuted())
    end
end

local function startJabraBridge()
    if not hs.fs.attributes(JABRA_HID_BIN) then return end
    if jabraTask and jabraTask:isRunning() then return end

    jabraStdoutBuf = ""
    jabraTask = hs.task.new(
        JABRA_HID_BIN,
        function(exitCode)
            jabraTask = nil
            -- Restart if exited unexpectedly (non-zero)
            if exitCode ~= 0 then
                hs.timer.doAfter(2, startJabraBridge)
            end
        end,
        function(_, stdOut)
            if stdOut and #stdOut > 0 then
                jabraStdoutBuf = jabraStdoutBuf .. stdOut
                while true do
                    local nl = jabraStdoutBuf:find("\n", 1, true)
                    if not nl then break end
                    local line = jabraStdoutBuf:sub(1, nl - 1):gsub("\r$", "")
                    jabraStdoutBuf = jabraStdoutBuf:sub(nl + 1)
                    if #line > 0 then
                        handleJabraLine(line)
                    end
                end
            end
            return true
        end,
        {}
    )
    if jabraTask then
        jabraTask:start()
    end
end

-- Sync initial state across CoreAudio watcher and Jabra bridge on load
attachInputWatcher()
startJabraBridge()
local initialMuted = mute.isMuted()
if not initialMuted then
    local dev = hs.audiodevice.defaultInputDevice()
    if dev and (dev:inputVolume() or 0) == 0 then
        suppressWatcherUntil = hs.timer.secondsSinceEpoch() + 0.3
        dev:setInputVolume(DEFAULT_INPUT_VOLUME)
    end
end
setMutedState(initialMuted)
applyMuteVisuals(initialMuted, false)

return mute
