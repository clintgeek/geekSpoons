-- server.lua: Embedded HTTP & HTTPS server for Android Tablet Stream Deck (Explicit Load Button Touch Handlers)
local server = {}

local spotify = require("spotify")
local mute = require("mute")
local meeting = require("meeting")
local ptt = require("ptt")
local winManager = require("window")
local audio = require("audio")
local screenshot = require("screenshot")
local record = require("record")
local apps = require("apps")
local attention = require("attention")
local camera = require("camera")
local calendar = require("calendar")
local weather = require("weather")
local idle = require("idle")
local agents = require("agents")
local env = require("env")

local httpServer = nil
local port = 8080

-- Response headers. The name is historical: this used to send
-- Access-Control-Allow-Origin: *, which let any web page open in any browser
-- on the LAN read /api/status (calendar titles, unread counts). The dashboard
-- is served from this same origin and never needed CORS.
local function corsHeaders(contentType)
    return {
        ["Content-Type"] = contentType or "text/html; charset=utf-8",
        ["Cache-Control"] = "no-cache, no-store, must-revalidate"
    }
end

-- Actions change things on this Mac -- they open the mic -- so they must come
-- from the dashboard, not from whatever page happens to be open in a browser
-- that can reach this port. This is not authentication (LAN devices are
-- trusted here by design); it stops a *web page* from using a trusted
-- browser as its proxy, which needs no credentials and no CORS:
-- <img src=".../api/action/talk_start"> was enough.
--
--   * POST only, so images, links and navigations can't trigger anything.
--   * A browser says where a POST came from. Reject it when that isn't us.
--   * No Origin header at all means not a browser (curl, a script): allowed.
--
-- DASHBOARD_ORIGINS in .env (comma-separated hostnames) adds origins to
-- accept, for a reverse proxy that doesn't pass the original Host through.
local function hostOf(value)
    if not value or value == "" then return nil end
    local h = tostring(value):lower()
    h = h:gsub("^%a[%w+.-]*://", "")
    h = h:gsub("[:/].*$", "")
    return h
end

local extraOrigins = {}
for item in (env.get("DASHBOARD_ORIGINS") or ""):gmatch("[^,%s]+") do
    local h = hostOf(item)
    if h then extraOrigins[h] = true end
end

local function actionAllowed(method, headers)
    if method ~= "POST" then return false, 405, "POST required" end

    local h = {}
    for k, v in pairs(headers or {}) do h[tostring(k):lower()] = tostring(v) end

    local site = h["sec-fetch-site"]
    if site == "same-origin" or site == "none" then return true end
    if site == "cross-site" then return false, 403, "cross-site request refused" end

    local origin = hostOf(h["origin"])
    if not origin then return true end
    if origin == hostOf(h["host"]) or origin == hostOf(h["x-forwarded-host"]) or extraOrigins[origin] then
        return true
    end
    return false, 403, "origin not allowed: " .. origin
end

local function jsonResponse(data)
    local ok, jsonStr = pcall(hs.json.encode, data)
    if not ok then
        print("json encode error: " .. tostring(jsonStr))
        return '{"error":"json encode failed"}', 500, corsHeaders("application/json")
    end
    return jsonStr, 200, corsHeaders("application/json")
end

local function getManifestJSON()
    local manifest = {
        name = "Hammerspoon Workstation Controller",
        short_name = "Workstation",
        description = "Hammerspoon Workstation Controller v2.4",
        start_url = "/",
        scope = "/",
        display = "fullscreen",
        orientation = "landscape",
        background_color = "#080D13",
        theme_color = "#080D13",
        icons = {
            {
                src = "/icon.svg",
                sizes = "512x512",
                type = "image/svg+xml",
                purpose = "any maskable"
            }
        }
    }
    return hs.json.encode(manifest), 200, corsHeaders("application/manifest+json")
end

local function getServiceWorkerJS()
    local sw = [[
        self.addEventListener('install', (e) => self.skipWaiting());
        self.addEventListener('activate', (e) => self.clients.claim());
        self.addEventListener('fetch', (e) => e.respondWith(fetch(e.request)));
    ]]
    return sw, 200, corsHeaders("application/javascript")
end

local function getIconSVG()
    local svg = [[<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
        <rect width="512" height="512" rx="100" fill="#060911"/>
        <circle cx="256" cy="256" r="200" fill="rgba(168, 85, 247, 0.2)" stroke="#00ff41" stroke-width="8"/>
        <text x="256" y="320" font-size="220" text-anchor="middle" fill="#00ff41" font-family="-apple-system, sans-serif" font-weight="bold">⚡</text>
    </svg>]]
    return svg, 200, corsHeaders("image/svg+xml")
end

-- The board designs and their skins are discovered from the files in the
-- config directory, so adding one is a matter of dropping a file in:
--
--   board-<id>.html          a design, served at /<id> (the home one at /).
--                            Names itself with
--                            <meta name="board" content="Name|short note">.
--   skin-<board>-<id>.css    a skin for that design: CSS loaded on top of it
--                            when the page is opened with ?skin=<id>. Names
--                            itself in its first line: /* skin: Name | note */
--
-- Ids are lowercase letters and digits only. That keeps the file names
-- unambiguous and means no request can name a path outside this directory.
-- /classic is the original dashboard, reachable by URL but not listed.
local BOARD_HOME = "neon"

local function readHead(file, bytes)
    local f = io.open(hs.configdir .. "/" .. file, "rb")
    if not f then return "" end
    local c = f:read(bytes) or ""
    f:close()
    return c
end

local function trim(s)
    return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", ""))
end

local function listBoards()
    local boards, byId, skins = {}, {}, {}
    for file in hs.fs.dir(hs.configdir) do
        local id = file:match("^board%-([a-z0-9]+)%.html$")
        if id then
            local name, note = readHead(file, 2048):match('<meta name="board" content="([^"|]*)|?([^"]*)"')
            local board = {
                id = id,
                name = trim(name) ~= "" and trim(name) or id,
                note = trim(note),
                path = (id == BOARD_HOME) and "/" or ("/" .. id),
                skins = {},
            }
            table.insert(boards, board)
            byId[id] = board
        end
        local boardId, skinId = file:match("^skin%-([a-z0-9]+)%-([a-z0-9]+)%.css$")
        if boardId then
            local name, note = readHead(file, 512):match("skin:%s*([^|\n*]*)|?([^\n*]*)")
            table.insert(skins, {
                board = boardId,
                id = skinId,
                name = trim(name) ~= "" and trim(name) or skinId,
                note = trim(note),
            })
        end
    end
    table.sort(skins, function(a, b) return a.name:lower() < b.name:lower() end)
    for _, skin in ipairs(skins) do
        local board = byId[skin.board]
        if board then
            table.insert(board.skins, { id = skin.id, name = skin.name, note = skin.note })
        end
    end
    -- Home first, the rest by name.
    table.sort(boards, function(a, b)
        if (a.id == BOARD_HOME) ~= (b.id == BOARD_HOME) then return a.id == BOARD_HOME end
        return a.name:lower() < b.name:lower()
    end)
    return boards
end

-- The file behind a document route, or nil.
local function boardFile(route)
    if route == "" or route == "/" or route == "/index.html" then
        return "/board-" .. BOARD_HOME .. ".html"
    end
    if route == "/classic" then return "/index.html" end
    local id = route:match("^/([a-z0-9]+)$")
    if id then
        local file = "/board-" .. id .. ".html"
        local f = io.open(hs.configdir .. file, "rb")
        if f then f:close(); return file end
    end
    return nil
end

local function getHTML(file)
    local f = io.open(hs.configdir .. file, "rb")
    if not f then
        return "dashboard not found", 500, corsHeaders("text/plain; charset=utf-8")
    end
    local c = f:read("*all")
    f:close()
    return c, 200, corsHeaders("text/html; charset=utf-8")
end

-- Static assets split out of index.html. An exact-match whitelist rather than
-- a path join, so no request can walk out of the config directory.
--
-- These are served no-store like everything else here. Caching them would be
-- the usual reason to split a page up, but this config already fought a stale
-- asset problem (hence the disabled service worker), and on a LAN the transfer
-- is free. The win being taken here is a navigable file, not a cached one.
local STATIC_FILES = {
    ["/app.css"] = "text/css; charset=utf-8",
    ["/app.js"]  = "application/javascript; charset=utf-8",
    -- Shared by every board design.
    ["/board-core.js"] = "application/javascript; charset=utf-8",
}

local function serveStatic(path)
    local f = io.open(hs.configdir .. path, "rb")
    if not f then
        return "not found: " .. path, 404, corsHeaders("text/plain; charset=utf-8")
    end
    local c = f:read("*all")
    f:close()
    return c, 200, corsHeaders(STATIC_FILES[path])
end

local function notFound(path)
    return "not found: " .. path, 404, corsHeaders("text/plain; charset=utf-8")
end

-- The tablet's own battery, as last reported by the board page running on it
-- (board-core.js). Kept in memory only: it is re-sent every minute, so a
-- reload loses nothing worth keeping.
local tabletBattery = nil

-- A version for "the board files on disk right now": the newest modification
-- time among the board files, with their count (so a deleted file changes it
-- too). Boards compare it with the one they loaded with and reload themselves
-- when it changes, so an edit reaches a tablet that never gets reloaded by
-- hand. Cached for a few seconds: /api/status is polled every second.
local boardVersionCache = { at = 0, v = "" }

local function boardVersion()
    local now = os.time()
    if boardVersionCache.v ~= "" and now - boardVersionCache.at < 5 then
        return boardVersionCache.v
    end
    local ok, v = pcall(function()
        local newest, count = 0, 0
        for file in hs.fs.dir(hs.configdir) do
            if file:match("^board%-[a-z0-9]+%.html$") or file:match("^skin%-[a-z0-9]+%-[a-z0-9]+%.css$")
                or file == "board-core.js" or file == "app.js" or file == "app.css" or file == "index.html" then
                local attr = hs.fs.attributes(hs.configdir .. "/" .. file)
                if attr then
                    count = count + 1
                    if attr.modification > newest then newest = attr.modification end
                end
            end
        end
        return tostring(newest) .. "-" .. tostring(count)
    end)
    if ok then
        boardVersionCache = { at = now, v = v }
    else
        print("boardVersion failed: " .. tostring(v))
    end
    return boardVersionCache.v
end

local function handleRequest(method, path, headers, body)
    if method == "OPTIONS" then
        return "", 200, corsHeaders()
    end

    if path:sub(1, 12) == "/api/action/" then
        local allowed, code, reason = actionAllowed(method, headers)
        if not allowed then
            print("refused " .. tostring(method) .. " " .. path .. ": " .. tostring(reason))
            return hs.json.encode({ status = "error", error = reason }), code, corsHeaders("application/json")
        end
    end

    if path == "/manifest.json" then
        return getManifestJSON()
    elseif path == "/sw.js" then
        return getServiceWorkerJS()
    elseif path == "/icon.svg" then
        return getIconSVG()
    elseif path == "/api/status" then
        local function safeStatus(fn)
            local ok, result = pcall(fn)
            if ok then return result else return { error = tostring(result) } end
        end
        local data = {
            version = boardVersion(),
            micMuted = safeStatus(function() return mute.isMuted() end),
            audio = safeStatus(function() return audio.getStatus() end),
            spotify = safeStatus(function() return spotify.getStatus() end),
            attention = safeStatus(function() return attention.getStatus() end),
            camera = safeStatus(function() return camera.getStatus() end),
            nextUp = safeStatus(function() return calendar.getStatus() end),
            weather = safeStatus(function() return weather.getStatus() end),
            idle = safeStatus(function() return idle.getStatus() end),
        }
        if tabletBattery then
            data.tablet = {
                supported = tabletBattery.supported,
                level = tabletBattery.level,
                charging = tabletBattery.charging,
                screen = tabletBattery.screen,
                ageSecs = os.time() - tabletBattery.at,
            }
        end
        return jsonResponse(data)
    elseif path == "/api/agents" then
        -- Which agents are waiting on the owner (agents.lua). Already JSON text.
        local ok, body = pcall(agents.getJSON)
        if not ok then
            print("agents.getJSON failed: " .. tostring(body))
            return '{"error":"agents status failed"}', 500, corsHeaders("application/json")
        end
        return body, 200, corsHeaders("application/json")
    elseif path == "/api/boards" then
        local ok, boards = pcall(listBoards)
        if not ok then
            print("listBoards failed: " .. tostring(boards))
            boards = {}
        end
        return jsonResponse({ home = BOARD_HOME, boards = boards })
    elseif path == "/api/debug/attention" then
        local data = {
            cached = attention.getStatus(),
            windows = {},
        }
        -- Resolve by bundle ID. hs.application.find() searches by name with
        -- exact=false, and on a miss it falls through to hs.window.find(),
        -- which runs allWindows() against every running app -- the same
        -- synchronous AX sweep the rest of this config goes out of its way to
        -- avoid. A miss is the normal case here, since these apps are often
        -- closed.
        local DEBUG_APPS = {
            ["Microsoft Outlook"] = "com.microsoft.Outlook",
            ["Microsoft Teams"]   = "com.microsoft.teams2",
            ["Slack"]             = "com.tinyspeck.slackmacgap",
            ["Google Chrome"]     = "com.google.Chrome",
        }
        for appName, bundleID in pairs(DEBUG_APPS) do
            local app = hs.application.applicationsForBundleID(bundleID)[1]
            if app then
                local wins = app:allWindows()
                local titles = {}
                for _, w in ipairs(wins) do
                    table.insert(titles, w:title())
                end
                data.windows[appName] = { pid = app:pid(), titles = titles }
            else
                data.windows[appName] = { found = false }
            end
        end
        return jsonResponse(data)
    elseif path:find("/api/action/set_output", 1, true) then
        local name = path:match("name=([^&]+)")
        if name then
            name = name:gsub("%%(%x%x)", function(h) return string.char(tonumber(h, 16)) end)
            local dev = hs.audiodevice.findDeviceByName(name)
            if dev then
                dev:setDefaultOutputDevice()
                return jsonResponse({status = "ok", output = dev:name()})
            end
        end
        return jsonResponse({status = "error", error = "device not found"})
    elseif path:find("/api/action/tablet_battery", 1, true) then
        local level = tonumber(path:match("level=(%d+)"))
        if level and level > 100 then level = 100 end
        tabletBattery = {
            supported = path:match("supported=1") ~= nil,
            level = level,
            charging = path:match("charging=1") ~= nil,
            -- the page's size in CSS pixels and its pixel ratio, e.g. 962x601x1.33
            screen = path:match("screen=([%dx%.]+)"),
            at = os.time(),
        }
        return jsonResponse({status = "ok"})
    elseif path:find("/api/action/agents_ack", 1, true) then
        -- The owner dismissed a wait on the agents strip (agents.lua).
        local key = path:match("[?&]key=([^&]+)")
        if key then key = key:gsub("%%(%x%x)", function(h) return string.char(tonumber(h, 16)) end) end
        if not agents.ack(key) then
            return jsonResponse({status = "error", error = "bad key"})
        end
        return jsonResponse({status = "ok"})
    elseif path:find("/api/action/join_meeting", 1, true) then
        local url = path:match("url=([^&]+)")
        if not url then
            return jsonResponse({status = "error", error = "missing url"})
        end
        -- Simple URL decode (hs.http.urlPartDecode can crash on some inputs)
        url = url:gsub("%%(%x%x)", function(h) return string.char(tonumber(h, 16)) end)
        -- Only allow http(s) links, and open without a shell (hs.urlevent)
        -- so a crafted url can't inject shell commands.
        if not url:match("^https?://") then
            return jsonResponse({status = "error", error = "invalid url"})
        end
        hs.timer.doAfter(0, function()
            pcall(function() hs.urlevent.openURL(url) end)
        end)
        return jsonResponse({status = "ok"})
    elseif path:find("/api/action/play_uri", 1, true) then
        local track = path:match("track=([^&]+)")
        local context = path:match("context=([^&]+)")
        if track or context then
            local function urlDecode(s) return s and s:gsub("%%(%x%x)", function(h) return string.char(tonumber(h, 16)) end) or "" end
            track = urlDecode(track)
            context = urlDecode(context)
            hs.timer.doAfter(0, function()
                spotify.playURI(track, context)
            end)
        end
        return jsonResponse({status = "ok"})
    elseif path:sub(1, 12) == "/api/action/" then
        local action = path:sub(13)

        -- Actions that return a result (synchronous, need pcall)
        local actionResults = {
            mute_toggle    = function() local m = mute.toggleMute(); meeting.toggleMute(m); return {micMuted = m} end,
            -- Push-to-talk runs on a lease (see ptt.lua): talk_start opens the
            -- mic, talk_hold renews while the button is held, and if the
            -- renewals stop the server re-mutes by itself.
            talk_start     = function() return {micMuted = ptt.start()} end,
            talk_hold      = function() local held = ptt.renew(); return {held = held, micMuted = mute.isMuted()} end,
            talk_stop      = function() return {micMuted = ptt.stop()} end,
            audio_mute     = function() return {audioMuted = audio.toggleMute()} end,
            cam_toggle     = function()
                meeting.toggleCamera()
                -- macOS takes a moment to report the camera as in use, so poll
                -- the state a few times across the settle window instead of
                -- once at 1.5s -- that lands the new state as soon as it's
                -- available rather than always waiting for the worst case.
                for _, delay in ipairs({0.3, 0.7, 1.2, 2.0}) do
                    hs.timer.doAfter(delay, function() camera.refresh() end)
                end
                -- Deliberately no camera state in the response: at this point
                -- it is still the pre-toggle value, and returning it made the
                -- frontend repaint the old state before the refresh landed.
                return {}
            end,
        }

        -- Actions that fire-and-forget (deferred via hs.timer)
        local actionDeferred = {
            audio_cycle        = function() audio.cycleOutput() end,
            leave_meeting      = function() meeting.leave() end,
            audio_volup        = function() audio.volumeUp() end,
            audio_voldown      = function() audio.volumeDown() end,
            snap_selection     = function() screenshot.selection() end,
            record_screen      = function() record.screen() end,
            app_chrome         = function() apps.smartLaunch("chrome") end,
            app_messages       = function() apps.smartLaunch("messages") end,
            app_chatgpt        = function() apps.smartLaunch("chatgpt") end,
            app_teams          = function() apps.smartLaunch("teams") end,
            app_slack          = function() apps.smartLaunch("slack") end,
            app_outlook        = function() apps.smartLaunch("outlook") end,
            app_outlookweb     = function() apps.smartLaunch("outlookweb") end,
            app_firefox        = function() apps.smartLaunch("firefox") end,
            spotify_playpause  = function() spotify.playPause() end,
            spotify_next       = function() spotify.nextTrack() end,
            spotify_prev       = function() spotify.previousTrack() end,
            spotify_shuffle    = function() spotify.toggleShuffle() end,
            spotify_repeat     = function() spotify.toggleRepeat() end,
            spotify_like       = function() spotify.likeCurrentTrack() end,
            app_managers_toolbox = function() apps.smartLaunch("managersToolbox") end,
            weather_refresh     = function() weather.refresh() end,
            window_split       = function() winManager.split5050() end,
            spotify_open       = function() hs.application.launchOrFocus("Spotify") end,
        }

        if actionResults[action] then
            local ok, result = pcall(actionResults[action])
            if ok then
                local response = {status = "ok"}
                for k, v in pairs(result) do response[k] = v end
                return jsonResponse(response)
            else
                return jsonResponse({status = "error", error = tostring(result)})
            end
        elseif actionDeferred[action] then
            hs.timer.doAfter(0, function()
                local ok, err = pcall(actionDeferred[action])
                if not ok then print("action '" .. action .. "' error: " .. tostring(err)) end
            end)
            return jsonResponse({status = "ok"})
        end

        return jsonResponse({status = "error", error = "unknown action: " .. action})
    end

    -- Serve the dashboard only for the document paths. Everything else used to
    -- fall through to a 200 with the full 98KB page, which masked typo'd API
    -- routes and made a missing asset look like a successful load.
    -- The path arrives with its query string attached; the page reads its own
    -- (?clock=1), so it must not stop the document from being found.
    local route = path:gsub("%?.*$", "")

    local board = boardFile(route)
    if board then
        return getHTML(board)
    end

    if route:match("^/skin%-[a-z0-9]+%-[a-z0-9]+%.css$") then
        local f = io.open(hs.configdir .. route, "rb")
        if f then
            local c = f:read("*all")
            f:close()
            return c, 200, corsHeaders("text/css; charset=utf-8")
        end
    end

    if STATIC_FILES[route] then
        return serveStatic(route)
    end

    return notFound(path)
end

function server.start()
    if httpServer then httpServer:stop() end

    -- Start HTTP Server on 8080, listening on all interfaces. This must
    -- be LAN-reachable: nginx runs on a separate network server and
    -- proxies hs.clintgeek.com to this machine's LAN IP. The security
    -- boundary is the home LAN itself (non-routable address behind the
    -- router) plus nginx's client-IP restrictions on the HTTPS side.
    -- Do NOT setInterface("loopback") — it 502s the dashboard.
    httpServer = hs.httpserver.new(false, true)
    httpServer:setName("Hammerspoon Stream Deck")
    httpServer:setPort(port)
    httpServer:setCallback(handleRequest)
    httpServer:start()
    print("Stream Deck HTTP Server running on port " .. port)
end

return server
