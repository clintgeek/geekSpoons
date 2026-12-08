-- agents.lua: which agents are waiting on the owner, for the boards.
--
-- Each machine in the hive runs a zulip-bridge that can say who is waiting
-- on the owner. scripts/agents_status.js asks every bridge and merges the
-- answers; this module runs it on a timer and keeps the last answer, and
-- server.lua serves that at /api/agents. The tablet reads only that: it
-- never talks to a bridge, and a bridge's bearer token never leaves the Mac.
--
-- Off unless .env has AGENT_BRIDGES: comma-separated entries of
--     <name>|<url>            e.g. mac|http://127.0.0.1:8377/status
--     <name>|<url>|<token file>   for a bridge that wants a bearer token;
--                                 the file must be mode 600
-- A file:// url is a fixture (see scripts/agents_status.js).
--
-- Blind is not green: when the script has not produced a fresh answer, the
-- response says so ("data": null) and the board shows "unknown", never
-- "nobody waiting".

local agents = {}

local env = require("env")
local nodebin = require("nodebin")

local SCRIPT_PATH = hs.configdir .. "/scripts/agents_status.js"
local POLL_INTERVAL = 15  -- seconds between polls of the bridges
local FETCH_TIMEOUT = 12  -- watchdog for a node process that never exits
local MAX_AGE = 50        -- an answer older than this is not shown as current

local specs, names = {}, {}
for item in (env.get("AGENT_BRIDGES") or ""):gmatch("[^,%s]+") do
    table.insert(specs, item)
    table.insert(names, item:match("^([^|]*)") or "?")
end

-- Waits the owner has acknowledged on a board, so they stop showing.
-- key -> os.time() of the ack. The key is the board's (machine|agent|id),
-- so a new message from the same agent shows again. Kept in hs.settings
-- so a reload doesn't bring them back; pruned after ACK_KEEP.
local SETTINGS_ACKED = "agents.acked"
local ACK_KEEP = 14 * 24 * 3600
local ACK_MAX = 200
local acked = hs.settings.get(SETTINGS_ACKED) or {}

local raw = nil      -- the script's last good output, as JSON text
local rawAt = 0
local refreshTimer = nil
local running = false
local taskRef = nil  -- keep hs.task alive so GC doesn't collect it before completion
local watchdog = nil

local function finish()
    running = false
    taskRef = nil
    if watchdog then
        watchdog:stop()
        watchdog = nil
    end
end

local function refresh()
    if #specs == 0 or running then return end
    local node = nodebin.path()
    if not node then
        print("[agents] node not found")
        return
    end
    running = true

    taskRef = hs.task.new(node, function(exitCode, stdOut, stdErr)
        finish()
        local text = (stdOut or ""):gsub("%s+$", "")
        local ok, data = pcall(hs.json.decode, text)
        if exitCode == 0 and ok and type(data) == "table" and type(data.machines) == "table" then
            raw = text
            rawAt = os.time()
        else
            -- Keep the old answer: it ages out by itself and the board then
            -- says "unknown".
            print("[agents] refresh failed: exit=" .. tostring(exitCode) .. " stderr=" .. tostring(stdErr))
        end
    end, hs.fnutils.concat({ SCRIPT_PATH }, specs))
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

-- Acknowledge one wait. False if the key is unusable.
function agents.ack(key)
    if type(key) ~= "string" or #key == 0 or #key > 300 or key:find("[%c]") then return false end
    local now = os.time()
    local kept, n = {}, 0
    for k, at in pairs(acked) do
        if type(at) == "number" and now - at < ACK_KEEP then kept[k] = at; n = n + 1 end
    end
    if n >= ACK_MAX then
        -- drop the oldest so the list cannot grow without bound
        local oldK, oldAt = nil, math.huge
        for k, at in pairs(kept) do if at < oldAt then oldK, oldAt = k, at end end
        if oldK then kept[oldK] = nil end
    end
    kept[key] = now
    acked = kept
    hs.settings.set(SETTINGS_ACKED, acked)
    return true
end

local function ackedJSON()
    local keys = {}
    for k in pairs(acked) do table.insert(keys, k) end
    if #keys == 0 then return "[]" end
    local ok, text = pcall(hs.json.encode, keys)
    return ok and text or "[]"
end

-- The body of /api/agents, as JSON text. The script's output is passed
-- through as it was written instead of being decoded and encoded again, so
-- an empty list stays a list.
--   {"enabled":false}                               not configured
--   {"enabled":true,"now":N,"age":S,"data":{...}}   data: what the script printed
--   {"enabled":true,"now":N,"data":null,"machines":[...]}   blind: no fresh answer
-- Both enabled forms also carry "acked":[keys], the waits the board hides.
function agents.getJSON()
    if #specs == 0 then return '{"enabled":false}' end
    local now = os.time()
    if raw and now - rawAt <= MAX_AGE then
        return '{"enabled":true,"now":' .. now .. ',"acked":' .. ackedJSON() .. ',"age":' .. (now - rawAt) .. ',"data":' .. raw .. '}'
    end
    local ok, list = pcall(hs.json.encode, names)
    return '{"enabled":true,"now":' .. now .. ',"acked":' .. ackedJSON() .. ',"data":null,"machines":' .. (ok and list or "[]") .. '}'
end

function agents.start()
    if refreshTimer then refreshTimer:stop() end
    if #specs == 0 then return end
    refresh()
    refreshTimer = hs.timer.doEvery(POLL_INTERVAL, refresh)
end

return agents
