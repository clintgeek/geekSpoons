-- callstatus.lua: tell Home Assistant when Chef is on a call or on camera.
--
-- HA shows it on the house dashboard and drives Office Lamp 2 from it
-- (Chef #1518, Server's order #1520). One-way and fire-and-forget:
--   call   = any microphone is in use
--   camera = any camera is in use
-- POSTed as JSON to a LAN-only HA webhook when either value changes and
-- holds for DEBOUNCE seconds, every HEARTBEAT seconds while either is true,
-- once at start and once on wake. HA clears both flags itself after 10
-- minutes of silence, so a failed post is only logged, never retried.
--
-- The webhook id is the only credential. It lives in a mode-600 file outside
-- this repo and must never be printed, logged or committed: log lines here
-- name the reason and the HTTP status, never the URL.

local callstatus = {}

local camera = require("camera")

local HA_WEBHOOK_BASE = "http://192.168.1.17:8123/api/webhook/"
local ID_FILE = os.getenv("HOME") .. "/.config/geekspoons/ha-call-webhook"

local POLL_SECS = 2
local DEBOUNCE_SECS = 5
local HEARTBEAT_SECS = 300
local TIMEOUT_SECS = 3

local url = nil
local sent = nil          -- last state posted: { call = bool, camera = bool }
local lastPostAt = 0
local seen = nil          -- state seen at the last poll
local seenSince = 0

local function log(msg)
    print("[callstatus] " .. msg)
end

local function readURL()
    local f = io.open(ID_FILE, "r")
    if not f then return nil end
    local id = (f:read("l") or ""):gsub("%s+", "")
    f:close()
    if id == "" or not id:match("^[%w_-]+$") then return nil end
    return HA_WEBHOOK_BASE .. id
end

local function micInUse()
    for _, dev in ipairs(hs.audiodevice.allInputDevices() or {}) do
        local ok, busy = pcall(function() return dev:inUse() end)
        if ok and busy then return true end
    end
    return false
end

local function current()
    local cam = camera.getStatus()
    return { call = micInUse(), camera = (cam and cam.inUse) == true }
end

local function same(a, b)
    return a and b and a.call == b.call and a.camera == b.camera
end

-- hs.http has no request timeout of its own, so a timer marks a post as
-- failed after TIMEOUT_SECS and a late answer is ignored.
local function post(state, why)
    if not url then return end
    sent = { call = state.call, camera = state.camera }
    lastPostAt = hs.timer.secondsSinceEpoch()
    local body = hs.json.encode(sent)
    local done = false
    local guard
    guard = hs.timer.doAfter(TIMEOUT_SECS, function()
        if done then return end
        done = true
        log("post timed out (" .. why .. ")")
    end)
    hs.http.asyncPost(url, body, { ["Content-Type"] = "application/json" }, function(code)
        if guard then guard:stop() end
        if done then return end
        done = true
        if type(code) ~= "number" or code < 200 or code >= 300 then
            log("post failed: HTTP " .. tostring(code) .. " (" .. why .. ")")
        end
    end)
end

local function tick()
    local now = hs.timer.secondsSinceEpoch()
    local cur = current()
    if not same(cur, seen) then
        seen, seenSince = cur, now
    end
    if not same(seen, sent) then
        if now - seenSince >= DEBOUNCE_SECS then post(seen, "change") end
    elseif (sent.call or sent.camera) and now - lastPostAt >= HEARTBEAT_SECS then
        post(sent, "heartbeat")
    end
end

function callstatus.start()
    url = readURL()
    if not url then
        log("no webhook id in ~/.config/geekspoons/ha-call-webhook; not reporting")
        return
    end
    -- camera.lua's first refresh lands 3s after start; post after it.
    callstatus._startTimer = hs.timer.doAfter(4, function()
        local cur = current()
        seen, seenSince = cur, hs.timer.secondsSinceEpoch()
        post(cur, "start")
    end)
    callstatus._pollTimer = hs.timer.doEvery(POLL_SECS, function()
        local ok, err = pcall(tick)
        if not ok then log("tick error: " .. tostring(err)) end
    end)
    callstatus._wakeWatcher = hs.caffeinate.watcher.new(function(event)
        if event == hs.caffeinate.watcher.systemDidWake then
            -- Give the camera poll a moment to catch up after sleep.
            callstatus._wakeTimer = hs.timer.doAfter(4, function()
                local cur = current()
                seen, seenSince = cur, hs.timer.secondsSinceEpoch()
                post(cur, "wake")
            end)
        end
    end)
    callstatus._wakeWatcher:start()
end

return callstatus
