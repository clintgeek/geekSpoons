local calendar = {}

local env = require("env")
local nodebin = require("nodebin")
local ICS_URL = env.get("CALENDAR_ICS_URL") or ""
local SCRIPT_PATH = os.getenv("HOME") .. "/.hammerspoon/scripts/calendar_ics.js"
local REFRESH_INTERVAL = 60 -- 1 minute in seconds
-- Watchdog for a node process that never exits. Without it the `running`
-- latch below stays set and the calendar stops refreshing for the session.
local FETCH_TIMEOUT = 45

-- The helper app (helper/main.swift) reads the Mac's own calendar store and
-- writes this file whenever the calendar changes, and once a minute. It
-- carries what the published feed never had (attendees, organizer,
-- availability). The feed stays as the fallback: it is used whenever the
-- file is missing, stale, or the helper was refused calendar access.
local HELPER_DIR = os.getenv("HOME") .. "/Library/Application Support/GeekSpoons"
local HELPER_FILE = HELPER_DIR .. "/calendar.json"
local HELPER_MAX_AGE = 180 -- seconds; the helper rewrites the file every 60

local cachedState = { available = false, title = "Loading calendar..." }
local helperWatcher = nil

local function readHelper()
    local attr = hs.fs.attributes(HELPER_FILE)
    if not attr or os.time() - attr.modification > HELPER_MAX_AGE then return nil end
    local f = io.open(HELPER_FILE, "r")
    if not f then return nil end
    local raw = f:read("*a")
    f:close()
    local ok, data = pcall(hs.json.decode, raw)
    if not ok or type(data) ~= "table" or data.denied then return nil end
    return data
end
local refreshTimer = nil
local running = false
local taskRef = nil -- keep hs.task alive so GC doesn't collect it before completion
local watchdog = nil

local function finish()
    running = false
    taskRef = nil
    if watchdog then
        watchdog:stop()
        watchdog = nil
    end
end

-- True when the helper has written a file before but it has gone stale: the
-- helper has stopped (most often, macOS is waiting for calendar permission
-- after a rebuild). The dashboard shows it, because nobody reads the log.
local helperDown = false

local function refresh()
    local fromHelper = readHelper()
    helperDown = (fromHelper == nil) and (hs.fs.attributes(HELPER_FILE) ~= nil)
    if fromHelper then
        cachedState = fromHelper
        return
    end
    if ICS_URL == "" then
        cachedState = { available = false, title = "No calendar source" }
        return
    end
    if running then return end
    running = true

    local node = nodebin.path()
    if not node then
        cachedState = { available = false, title = "node not found" }
        running = false
        print("[calendar] node not found")
        return
    end

    taskRef = hs.task.new(node, function(exitCode, stdOut, stdErr)
        finish()
        if exitCode == 0 and stdOut and stdOut:gsub("%s+$", "") ~= "" then
            local ok, data = pcall(hs.json.decode, stdOut)
            if ok and data and type(data) == "table" then
                cachedState = data
            else
                cachedState = { available = false, title = "No upcoming events" }
            end
        else
            print("[calendar] refresh failed: exit=" .. tostring(exitCode) .. " stderr=" .. tostring(stdErr))
            cachedState = { available = false, title = "Calendar unavailable" }
        end
    end, { SCRIPT_PATH, ICS_URL })
    if not taskRef then
        running = false
        return
    end
    taskRef:start()

    watchdog = hs.timer.doAfter(FETCH_TIMEOUT, function()
        watchdog = nil
        if taskRef then
            pcall(function() taskRef:terminate() end)
            taskRef = nil
            running = false
        end
    end)
end

function calendar.getStatus()
    if type(cachedState) == "table" then cachedState.helperDown = helperDown or nil end
    return cachedState
end

function calendar.start()
    if refreshTimer then refreshTimer:stop() end
    if helperWatcher then helperWatcher:stop() end
    if ICS_URL == "" then
        print("[calendar] CALENDAR_ICS_URL not set in .env; relying on the helper app alone")
    end
    refresh()
    refreshTimer = hs.timer.doEvery(REFRESH_INTERVAL, refresh)
    -- Pick up the helper's rewrites as they happen, not on the next tick.
    if hs.fs.attributes(HELPER_DIR) then
        helperWatcher = hs.pathwatcher.new(HELPER_DIR, function(files)
            for _, f in ipairs(files) do
                if f:sub(-13) == "calendar.json" then refresh() return end
            end
        end)
        helperWatcher:start()
    end
end

return calendar
