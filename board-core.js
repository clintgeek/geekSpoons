// board-core.js -- everything the board designs have in common.
//
// A design (board-*.html) is markup, CSS and one function, Board.render(now),
// that draws its own clock and calendar. Everything that talks to the Mac
// lives here, once: the mic, camera and push-to-talk keys, the action
// buttons, unread counts, the player, volume, the status poll, the playlist
// sheet and the design switcher. Push-to-talk in particular must not exist in
// three slightly different copies.
//
// The core finds its elements by id / data attribute and skips any a design
// leaves out:
//   #mic #micIcon #micName #micHint      #cam #camIcon #camName #camHint
//   #talk                                [data-act="<action>"]
//   [data-sig="<attention id>"] with .c (count) and optional .sub (label)
//   [data-join="<url>"]                  #plOpen (opens the playlist sheet)
//   #track #artist #art #cover #pos #dur #fill #playIcon #shuf
//   #segs #lvl #volText #outName         #date #wx #linkText #batt
//   .mark (the GEEKSPOONS wordmark: opens the design switcher)
//   #call with #callWhen #callTitle #callJoin and any other button to dismiss
//   (the incoming-call banner; gets class "on" around a meeting's start)
//   #agents with #agWho #agKind #agWhere #agQ > #agText #agAge #agMore #agBlind
//   (agents waiting on you; sets body.agents-on only while there is something
//   to say, and .declared / .question / .blind on #agents)
// <html data-board="<id>"> names the design, so the right skin file is loaded.
// It sets body.live while the mic is open and body.lost when the Mac stops
// answering, and body.glitch for a moment whenever the state changes (mic,
// meeting, incoming call); what those look like is the design's business.
'use strict';
window.Board = (function () {
    const $ = (id) => document.getElementById(id);
    const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const pad = (n) => (n < 10 ? '0' : '') + n;
    const post = (path, extra) => fetch('/api/action/' + path, Object.assign({ method: 'POST', body: '{}' }, extra)).then(r => r.json());
    // Only touch the DOM when the markup really changed. A tap is a press and
    // a release on the same element; rebuilding it in between swallows the tap.
    const setHTML = (el, html) => { if (el && el._html !== html) { el._html = html; el.innerHTML = html; } };
    const setText = (id, text) => { const el = $(id); if (el && el.textContent !== text) el.textContent = text; };

    // ------------------------------------------------------------ skin
    // A skin is a stylesheet laid over a design: skin-<board>-<skin>.css,
    // asked for with ?skin=<skin>. Loaded here, first thing, so the base
    // colours show for as short a time as possible.
    const BOARD_ID = document.documentElement.dataset.board || '';
    const SKIN = (location.search.match(/[?&]skin=([a-z0-9]+)/) || [])[1] || '';
    if (BOARD_ID && SKIN) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = '/skin-' + BOARD_ID + '-' + SKIN + '.css';
        document.head.appendChild(link);
    }

    // ------------------------------------------------------------ phone
    // The home address (/) on a phone-sized touch screen goes to the Pocket
    // board, so the phone needs no bookmark of its own. Only the home address:
    // a design picked by name (/neon, /brief...) stays put, and ?stay keeps
    // the home design on purpose. The Fire lays out at 961x577 or more, the
    // Pixel 2 XL at 823x411, so a short side under 480 CSS px is a phone.
    if ((location.pathname === '/' || location.pathname === '/index.html') &&
        !/[?&]stay\b/.test(location.search) && navigator.maxTouchPoints > 0 &&
        Math.min(window.innerWidth, window.innerHeight) < 480) {
        location.replace('/pocket' + location.search);
    }

    const PLAYLISTS = [
        ['Rust and Rain', 'spotify:track:1DCdIWCE5UFiObCsTSpKFv', 'spotify:playlist:0NyPLheWZbkk2wgwq7NIC8'],
        ['Peak', 'spotify:track:7zaZlzl0XhthNwH3GQcyZ0', 'spotify:playlist:7Eldq78AevyJ8vSnbGpu9d'],
        ["Windows Down Crusin'", 'spotify:track:5vYA1mW9g2Coh1HUFUSmlb', 'spotify:playlist:6PP4LnUwxEYitIC9Z0dOv1'],
        ['Deep House Relax', 'spotify:track:5eewTcv33R0w9DmyJU9R1W', 'spotify:playlist:37i9dQZF1DX2TRYkJECvfC'],
        ['Anger Management 101', 'spotify:track:3ckd4YA4LcD3j50rfIVwUe', 'spotify:playlist:0BsPYkpv2PWHCNiYzn2eTa'],
        ['Your Liked Songs', '', 'spotify:user:spotify:collection'],
    ];

    const state = { schedule: [], fails: 0 };
    const B = { $, esc, pad, post, setHTML, setText, state, render: function () {} };

    // ------------------------------------------------------------ time helpers
    B.tf = (d) => { let h = d.getHours() % 12; if (h === 0) h = 12; return h + ':' + pad(d.getMinutes()) + (d.getHours() < 12 ? 'a' : 'p'); };
    B.hm = (d) => { let h = d.getHours() % 12; if (h === 0) h = 12; return h + ':' + pad(d.getMinutes()); };
    B.countdown = (ms) => {
        const s = Math.max(0, Math.floor(ms / 1000));
        if (s >= 86400) return Math.round(s / 86400) + 'd';
        if (s >= 3600) return Math.floor(s / 3600) + 'h ' + pad(Math.floor(s % 3600 / 60)) + 'm';
        return pad(Math.floor(s / 60)) + ':' + pad(s % 60);
    };
    // Events with a start and an end, i.e. not all-day entries.
    B.timed = () => state.schedule.filter(e => !e.allDay && !e.free && e.start && e.end);
    // What is on now, what is next, and how far through / how close we are.
    //   frac: share of the current meeting still to run, or -- inside the last
    //         hour before the next one -- how much of that hour has gone.
    //   closing: the current meeting has five minutes or less left.
    B.agenda = (now) => {
        const t = now.getTime(), evs = B.timed();
        // Double bookings: a meeting you accepted outranks one you have not
        // (tentative), and the rest of the clash is reported, not dropped.
        //   cur: of everything in progress, accepted first, then earliest start.
        //   nxt: the earliest start; among meetings starting within five
        //        minutes of it, accepted first.
        //   curAlso / nxtAlso: the other meetings overlapping cur / nxt.
        const S = e => new Date(e.start).getTime(), E = e => new Date(e.end).getTime();
        const rank = (a, b) => (a.tentative ? 1 : 0) - (b.tentative ? 1 : 0) || S(a) - S(b);
        const running = evs.filter(e => S(e) <= t && t < E(e)).sort(rank);
        const coming = evs.filter(e => S(e) > t);
        const cur = running[0];
        const nxt = coming.length ? coming.filter(e => S(e) - S(coming[0]) <= 5 * 60e3).sort(rank)[0] : undefined;
        const clash = (x, pool) => x ? pool.filter(e => e !== x && e !== cur && S(e) < E(x) && E(e) > S(x)) : [];
        const out = { evs, cur, nxt, frac: 0, closing: false, left: 0, until: 0,
            curAlso: running.slice(1), nxtAlso: clash(nxt, coming),
            // inCall: true / false, or undefined if unknown. callSince: when this page first saw the call.
            inCall: state.inCall, callSince: state.callSince || 0 };
        if (cur) {
            const s = new Date(cur.start).getTime(), en = new Date(cur.end).getTime();
            out.left = en - t;
            out.closing = out.left <= 5 * 60e3;
            out.frac = Math.max(0, Math.min(1, out.left / (en - s)));
        }
        if (nxt) {
            out.until = new Date(nxt.start).getTime() - t;
            if (!cur && out.until <= 3600e3) out.frac = 1 - out.until / 3600e3;
        }
        return out;
    };
    // A meeting can be joined from the board while it runs and for the
    // fifteen minutes before it starts.
    B.joinable = (e, now) => {
        if (!e || !e.joinURL) return false;
        const s = new Date(e.start).getTime(), en = new Date(e.end).getTime(), t = now.getTime();
        return t < en && s - t <= 15 * 60e3;
    };

    // ------------------------------------------------------------ glitch
    // body.glitch for a third of a second on a change of state. A design
    // that styles it gets a flicker; one that doesn't never notices.
    let glitchTimer = 0;
    B.glitch = function () {
        const b = document.body;
        b.classList.remove('glitch');
        void b.offsetWidth; // restart a CSS animation that is already running
        b.classList.add('glitch');
        clearTimeout(glitchTimer);
        glitchTimer = setTimeout(() => b.classList.remove('glitch'), 380);
    };

    // ------------------------------------------------------------ incoming call
    // For designs with a #call banner: shown from a minute before a meeting
    // starts until two minutes after, or until it is answered or dismissed.
    // Only the banner's text is ever rewritten, never its markup, so a tap
    // on JOIN can't be swallowed by a redraw.
    const CALL_BEFORE = 60e3, CALL_AFTER = 120e3;
    let callDismissed = null, lastCur;
    function renderCall(now, ag) {
        const el = $('call');
        if (!el) return;
        const t = now.getTime();
        const e = ag.evs.find(v => { const s = new Date(v.start).getTime(); return s - t <= CALL_BEFORE && t - s <= CALL_AFTER; });
        const key = e ? e.start + '|' + (e.title || '') : null;
        const show = !!e && key !== callDismissed;
        if (show) {
            const d = new Date(e.start).getTime() - t;
            setText('callWhen', d > 0 ? 'INCOMING // STARTS IN ' + B.countdown(d) : 'INCOMING // STARTED ' + B.countdown(-d) + ' AGO');
            setText('callTitle', e.title || 'Untitled');
            const j = $('callJoin');
            if (j) {
                if (e.joinURL) { j.dataset.join = e.joinURL; j.style.display = ''; } else { delete j.dataset.join; j.style.display = 'none'; }
            }
            el._key = key;
        }
        if (el.classList.contains('on') !== show) { el.classList.toggle('on', show); if (show) B.glitch(); }
    }
    function wireCall() {
        const el = $('call');
        // JOIN carries data-join, which the delegated tap listener acts on.
        if (el) el.addEventListener('click', (e) => { if (e.target.closest('button')) callDismissed = el._key; });
    }
    // A meeting starting or ending is a change of state too.
    function watchAgenda(now) {
        const ag = B.agenda(now);
        renderCall(now, ag);
        if (!state.schedule.length) return;
        const k = ag.cur ? ag.cur.start + '|' + (ag.cur.title || '') : '';
        if (lastCur !== undefined && k !== lastCur) B.glitch();
        lastCur = k;
    }

    // ------------------------------------------------------------ mic / camera
    function setMic(muted) {
        const wasLive = document.body.classList.contains('live');
        document.body.classList.toggle('live', !muted);
        if (wasLive !== !muted) B.glitch();
        const b = $('mic');
        if (!b) return;
        b.classList.toggle('hot', !muted);
        b.classList.toggle('safe', !!muted);
        const icon = $('micIcon');
        if (icon) icon.className = 'ph-bold ' + (muted ? 'ph-microphone-slash' : 'ph-microphone');
        setText('micName', muted ? 'MIC MUTED' : 'MIC LIVE');
        setText('micHint', muted ? 'tap to go live' : 'they can hear you');
    }
    function setCam(on) {
        const b = $('cam');
        if (!b) return;
        b.classList.toggle('hot', !!on);
        const icon = $('camIcon');
        if (icon) icon.className = 'ph-bold ' + (on ? 'ph-video-camera' : 'ph-video-camera-slash');
        setText('camName', on ? 'CAM ACTIVE' : 'CAMERA');
        setText('camHint', on ? 'they can see you' : 'off');
    }
    function wireMicCam() {
        const mic = $('mic'), cam = $('cam');
        // Repaint on the tap, before the round trip; the response and the
        // polls that follow reconcile a wrong guess.
        if (mic) mic.addEventListener('click', () => {
            setMic(!mic.classList.contains('safe'));
            post('mute_toggle').then(d => { if (d && d.micMuted !== undefined) setMic(d.micMuted); }).catch(() => {});
            setTimeout(poll, 300);
        });
        if (cam) cam.addEventListener('click', () => {
            setCam(!cam.classList.contains('hot'));
            post('cam_toggle').catch(() => {});
            // macOS is slow to report the camera, so look again across the settle window.
            [300, 800, 1400, 2200].forEach(d => setTimeout(poll, d));
        });
    }

    // ------------------------------------------------------------ push to talk
    // The server only keeps the mic open on a short lease (ptt.lua). While
    // the key is held we renew it; if this page dies, sleeps or loses the
    // network the renewals stop and the server re-mutes on its own. The
    // release request is the fast path, not the safety net.
    function wireTalk() {
        const key = $('talk');
        if (!key) return;
        const RENEW_MS = 700; // well inside the server's 2.5s lease
        let timer = null;
        const drop = () => { key.classList.remove('hot'); if (timer) { clearInterval(timer); timer = null; } };
        const start = () => {
            if (key.classList.contains('hot')) return;
            key.classList.add('hot');
            setMic(false);
            post('talk_start').then(d => { if (d && d.micMuted !== undefined) setMic(d.micMuted); }).catch(() => {});
            timer = setInterval(() => {
                post('talk_hold').then(d => {
                    // held === false: the lease ran out server-side (or
                    // Hammerspoon reloaded) and the mic is already muted.
                    if (d && d.held === false && key.classList.contains('hot')) { drop(); setMic(d.micMuted !== undefined ? d.micMuted : true); }
                }).catch(() => {}); // unreachable: the server's lease handles it
            }, RENEW_MS);
        };
        const stop = () => {
            if (!key.classList.contains('hot')) return;
            drop();
            setMic(true);
            // keepalive lets the request outlive the page when the release
            // is caused by the page going away.
            post('talk_stop', { keepalive: true }).then(d => { if (d && d.micMuted !== undefined) setMic(d.micMuted); }).catch(() => {});
        };
        key.addEventListener('mousedown', start);
        key.addEventListener('mouseup', stop);
        key.addEventListener('mouseleave', stop);
        // A long press is what a kiosk browser turns into its own menu or
        // settings screen, and that takes the touch away (touchcancel), which
        // lets go of the key. Holding this key is the whole job, so the long
        // press must reach nobody but us. Same for the rest of the board.
        document.documentElement.style.webkitTouchCallout = 'none';
        document.addEventListener('contextmenu', (e) => e.preventDefault());
        key.addEventListener('touchstart', (e) => { e.preventDefault(); start(); });
        key.addEventListener('touchend', (e) => { e.preventDefault(); stop(); });
        // The OS can take a touch away without ever sending touchend.
        key.addEventListener('touchcancel', stop);
        // Anything that means "nobody is looking at this key any more".
        window.addEventListener('blur', stop);
        window.addEventListener('pagehide', stop);
        document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
    }
    const talkHeld = () => { const k = $('talk'); return !!(k && k.classList.contains('hot')); };

    // ------------------------------------------------------------ taps
    // One delegated listener, so designs can rebuild their markup freely.
    function wireTaps() {
        document.addEventListener('click', (e) => {
            const act = e.target.closest('[data-act]');
            if (act) { post(act.dataset.act).catch(() => {}); setTimeout(poll, 300); return; }
            const join = e.target.closest('[data-join]');
            if (join) { post('join_meeting?url=' + encodeURIComponent(join.dataset.join)).catch(() => {}); return; }
            if (e.target.closest('#agAck')) { ackAgent(); return; }
            if (e.target.closest('#plOpen')) { openSheet('sheet'); return; }
            if (e.target.closest('.mark')) { openSheet('designs'); return; }
        });
    }

    // ------------------------------------------------------------ sheets
    const openSheet = (id) => { const s = $(id); if (s) s.classList.add('open'); };
    function buildSheets() {
        const wrap = document.createElement('div');
        wrap.innerHTML =
            '<div class="sheet" id="sheet"><div class="box"><div class="label">Playlists</div>' +
            PLAYLISTS.map((p, i) => '<button class="pl" data-pl="' + i + '">' + esc(p[0]) + '</button>').join('') +
            '</div></div>' +
            '<div class="sheet" id="designs"><div class="box"><div class="label">Board design</div><div id="designList"></div></div></div>';
        while (wrap.firstChild) document.body.appendChild(wrap.firstChild);

        $('sheet').addEventListener('click', (e) => {
            const b = e.target.closest('[data-pl]');
            if (b) {
                const p = PLAYLISTS[+b.dataset.pl];
                post('play_uri?track=' + encodeURIComponent(p[1]) + '&context=' + encodeURIComponent(p[2])).catch(() => {});
                setTimeout(poll, 600);
            }
            if (b || e.target === $('sheet')) $('sheet').classList.remove('open');
        });
        loadDesigns();
        $('designs').addEventListener('click', (e) => {
            const b = e.target.closest('[data-design]');
            if (b && !b.classList.contains('cur')) { location.href = b.dataset.design; return; }
            if (b || e.target === $('designs')) $('designs').classList.remove('open');
        });
    }

    // The server lists whatever board-*.html and skin-*.css files exist, so a
    // new design or skin shows up here without this file changing.
    function loadDesigns() {
        const here = location.pathname.replace(/\/index\.html$/, '/');
        const row = (label, note, href, cur, sub) =>
            '<button class="pl' + (sub ? ' sub' : '') + (cur ? ' cur' : '') + '" data-design="' + esc(href) + '">' +
            esc(label) + ' <small>' + esc(note) + (cur ? (note ? ' · ' : '') + 'showing' : '') + '</small></button>';
        fetch('/api/boards')
            .then(r => r.json())
            .then(d => {
                let html = '';
                (Array.isArray(d.boards) ? d.boards : []).forEach(b => {
                    const mine = b.path === here;
                    html += row(b.name, b.note, b.path, mine && !SKIN, false);
                    (Array.isArray(b.skins) ? b.skins : []).forEach(k => {
                        html += row(k.name, k.note, b.path + '?skin=' + k.id, mine && SKIN === k.id, true);
                    });
                });
                setHTML($('designList'), html || '<div class="label">No designs found</div>');
            })
            .catch(() => setHTML($('designList'), '<div class="label">Design list unavailable</div>'));
    }

    // ------------------------------------------------------------ status renderers
    function renderSignals(att) {
        document.querySelectorAll('[data-sig]').forEach(el => {
            const a = (att && att[el.dataset.sig]) || {};
            const hasCount = a.count > 0 && (a.severity === 'attention' || a.severity === 'urgent');
            el.classList.toggle('attention', hasCount && a.severity === 'attention');
            el.classList.toggle('urgent', hasCount && a.severity === 'urgent');
            el.classList.toggle('loading', a.severity === 'loading');
            el.classList.toggle('unreadable', a.severity === 'unreadable');
            const c = el.querySelector('.c'), sub = el.querySelector('.sub');
            const count = hasCount ? (a.count > 99 ? '99+' : String(a.count)) : a.severity === 'unreadable' ? '?' : a.severity === 'loading' ? '…' : '';
            if (c && c.textContent !== count) c.textContent = count;
            const label = hasCount ? '' : (a.severity === 'unreadable' || a.severity === 'loading') ? (a.label || '') : 'quiet';
            if (sub && sub.textContent !== label) sub.textContent = label;
        });
    }

    const mmss = (s) => Math.floor(s / 60) + ':' + pad(Math.floor(s % 60));
    let lastArt = null;
    function renderPlayer(sp) {
        if (!sp) return;
        document.body.classList.toggle('player-off', !sp.isRunning);
        document.body.classList.toggle('player-on', !!sp.isPlaying);
        setText('track', sp.isRunning ? (sp.track || 'Nothing playing') : 'Spotify is closed');
        setText('artist', sp.artist || '');
        const art = sp.artworkUrl || '';
        // The URL goes into a CSS url(); only ever an http(s) one.
        if (art !== lastArt && (art === '' || /^https?:\/\//.test(art))) {
            lastArt = art;
            const v = art ? 'url("' + art.replace(/["\\]/g, '') + '")' : 'none';
            ['art', 'cover'].forEach(id => { const el = $(id); if (el) el.style.backgroundImage = v; });
        }
        const pos = sp.position || 0, dur = sp.duration || 0;
        setText('pos', mmss(pos));
        setText('dur', mmss(dur));
        const fill = $('fill');
        if (fill) fill.style.width = (dur ? pos / dur * 100 : 0) + '%';
        const play = $('playIcon');
        if (play) play.className = 'ph-bold ' + (sp.isPlaying ? 'ph-pause' : 'ph-play');
        const shuf = $('shuf');
        if (shuf) shuf.classList.toggle('on', !!sp.shuffle);
    }

    const VOL_SEGS = 12;
    function renderAudio(a) {
        if (!a) return;
        const vol = a.volume || 0, lit = Math.round(vol / 100 * VOL_SEGS);
        const segs = $('segs');
        if (segs) segs.querySelectorAll('s').forEach((s, i) => s.classList.toggle('on', i < lit));
        const lvl = $('lvl');
        if (lvl) lvl.classList.toggle('off', !!a.isMuted);
        setText('volText', a.isMuted ? 'MUTED' : vol + '%');
        setText('outName', a.name || 'Output');
    }

    function renderWeather(w) {
        const ok = w && w.available;
        // Optional parts: #wxTemp #wxCond #wxRain #wxFeels #wxWind #wxHum #wxHiLo.
        setText('wxTemp', ok ? (w.temp || '--') + '\u00B0' : '--');
        setText('wxCond', ok ? (w.condition || '') : 'No weather');
        setText('wxRain', ok && w.rainChance != null ? w.rainChance + '% precip' : '');
        setText('wxFeels', ok && w.feelsLike ? 'feels ' + w.feelsLike + '\u00B0' : '');
        setText('wxWind', ok && w.windMph ? (w.windDir || '') + ' ' + w.windMph + ' mph' : '');
        setText('wxHum', ok && w.humidity ? w.humidity + '% rh' : '');
        const f = ok && Array.isArray(w.forecast) && w.forecast[0];
        setText('wxHiLo', f ? f.maxTemp + '\u00B0 / ' + f.minTemp + '\u00B0' : '');
        setText('wx', (!w || !w.available) ? '' : (w.temp || '') + '° ' + (w.condition || '') + (w.rainChance ? ' · ' + w.rainChance + '% PRECIP' : ''));
    }

    function draw() {
        const now = new Date();
        setText('date', now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }));
        try { B.render(now); } catch (err) { console.log('render failed:', err); }
        watchAgenda(now);
        renderAgents(now.getTime());
    }

    // ------------------------------------------------------------ agents waiting
    // For designs with an #agents strip: which agents are waiting on you,
    // from /api/agents (agents.lua merges what each machine's bridge says).
    // The strip is absent unless there is something to say, so its appearing
    // is the signal. One wait is shown at a time and holds still; several
    // take turns. A question too long for its space is cut off with an
    // ellipsis; nothing scrolls. Each wait has an ACK key (#agAck): the Mac
    // remembers the ack (agents.lua) and every board stops showing it. A new
    // message from the same agent is a new wait and shows again.
    //
    // Three rules:
    //   Blind is not green. A machine whose bridge could not be read is
    //   named as unknown, and so is everything when the Mac stops answering
    //   or its own poll has gone stale.
    //   The question is model output: it goes in with textContent, never as
    //   markup.
    //   Nothing here is a secret: the bridges' tokens stay on the Mac.
    const AG_POLL_MS = 5000, AG_ROTATE_MS = 10000, AG_FAILS = 3;
    const ag = { view: null, fails: 0, wasOn: false, busy: false, shown: null, acked: new Set() };
    const list = (v) => Array.isArray(v) ? v : [];
    // One wait's identity for acks: machine|agent|message id, or the
    // question itself when the bridge gave no id.
    B.agentKey = (w) => String(w.machine || '') + '|' + String(w.agent || '') + '|' +
        (w.message_id != null ? String(w.message_id) : 'q:' + String(w.question || '').slice(0, 200));
    // What the strip should say, from one /api/agents answer.
    //   null (nothing to show) or { waits, blind: [labels], now, at }
    //   `local` is acks this page has sent that the Mac may not echo yet.
    B.agentsView = function (d, at, local) {
        if (!d || d.enabled !== true) return null;
        const acked = new Set(list(d.acked).map(String));
        if (local) local.forEach(k => acked.add(k));
        if (!d.data || typeof d.data !== 'object') {
            const names = list(d.machines).map(String);
            return { waits: [], blind: names.length ? names : ['any machine'], now: +d.now || 0, at };
        }
        const machines = list(d.data.machines);
        const blind = machines.filter(m => m && m.state !== 'ok').map(m => String(m.label || m.name || '?'));
        const waits = list(d.data.waits).filter(w => w && typeof w === 'object' && !acked.has(B.agentKey(w)));
        return { waits, blind, now: +d.now || 0, at };
    };
    function pollAgents() {
        if (!$('agents') || ag.busy || document.hidden) return;
        ag.busy = true;
        const ctl = new AbortController();
        const kill = setTimeout(() => ctl.abort(), 4000);
        fetch('/api/agents', { signal: ctl.signal })
            .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
            .then(d => {
                ag.fails = 0;
                // Once the Mac echoes an ack, this page need not hold it.
                list(d && d.acked).forEach(k => ag.acked.delete(String(k)));
                ag.view = B.agentsView(d, Date.now(), ag.acked);
                ag.wasOn = !!(d && d.enabled === true);
            })
            .catch(() => {
                // Only a board that has seen the feature switched on may call
                // silence "unknown"; otherwise a Mac without it would nag.
                if (++ag.fails >= AG_FAILS && ag.wasOn) ag.view = { waits: [], blind: ['the Mac'], now: 0, at: Date.now() };
            })
            .finally(() => { clearTimeout(kill); ag.busy = false; renderAgents(Date.now()); });
    }
    function renderAgents(t) {
        const el = $('agents');
        if (!el) return;
        const v = ag.view, on = !!v && (v.waits.length > 0 || v.blind.length > 0);
        if (document.body.classList.contains('agents-on') !== on) document.body.classList.toggle('agents-on', on);
        if (!on) { ag.shown = null; return; }
        const n = v.waits.length, i = n ? Math.floor(t / AG_ROTATE_MS) % n : 0, w = n ? v.waits[i] : null;
        const declared = !!w && w.kind === 'declared';
        flagEl(el, 'declared', declared);
        flagEl(el, 'question', !!w && !declared);
        flagEl(el, 'blind', !w);
        const noWord = v.blind.length ? 'No word from ' + v.blind.join(', ') : '';
        if (w) {
            setText('agWho', String(w.display || w.agent || 'Agent'));
            setText('agKind', declared ? 'needs you' : 'asked');
            setText('agWhere', w.direct ? 'direct message' : '#' + (w.channel || '?') + ' > ' + (w.topic || '?'));
            setText('agText', String(w.question || ''));
            // Age by the Mac's clock, carried forward by this page's own.
            const age = typeof w.since === 'number' && v.now ? (v.now - w.since) * 1000 + (t - v.at) : NaN;
            setText('agAge', isNaN(age) ? '' : B.spanText(age));
            setText('agMore', n > 1 ? (i + 1) + ' / ' + n : '');
            setText('agBlind', noWord);
        } else {
            setText('agWho', 'Agents');
            setText('agKind', 'unknown');
            setText('agWhere', '');
            setText('agText', noWord + ': cannot tell who is waiting');
            setText('agAge', '');
            setText('agMore', '');
            setText('agBlind', '');
        }
        ag.shown = w;
        const ack = $('agAck');
        if (ack) ack.hidden = !w;
    }
    // ACK: hide the wait on this page at once, then tell the Mac so every
    // board drops it. If the Mac never hears, the wait comes back on its own.
    function ackAgent() {
        const w = ag.shown;
        if (!w) return;
        const key = B.agentKey(w);
        ag.acked.add(key);
        if (ag.view) ag.view.waits = ag.view.waits.filter(x => B.agentKey(x) !== key);
        renderAgents(Date.now());
        post('agents_ack?key=' + encodeURIComponent(key))
            .then(r => { if (!r || r.status !== 'ok') ag.acked.delete(key); })
            .catch(() => ag.acked.delete(key))
            .finally(() => setTimeout(pollAgents, 300));
    }
    const flagEl = (el, c, want) => { if (el.classList.contains(c) !== want) el.classList.toggle(c, want); };

    // ------------------------------------------------------------ pixel shift
    // The board is on screen around the clock and most of it never changes.
    // An LCD doesn't burn in, but a hard edge held on the same pixels for
    // weeks leaves a ghost. So every few minutes the whole board moves to a
    // new spot within a few pixels of home -- too little to notice, enough
    // that no edge stays put. It works on the .deck wrapper, so every design
    // and skin gets it; the designs' edge padding is wider than the shift.
    const SHIFT_PX = 3, SHIFT_MS = 3 * 60 * 1000;
    function shiftBoard() {
        const deck = document.querySelector('.deck');
        if (!deck) return;
        const r = () => Math.round((Math.random() * 2 - 1) * SHIFT_PX);
        deck.style.transform = 'translate(' + r() + 'px,' + r() + 'px)';
    }

    // ------------------------------------------------------------ tablet battery
    // The tablet this runs on lives on its charger. Where the browser will
    // say (secure origins only), show its charge in #batt and tell the Mac,
    // which is the first half of a charge limiter: the Mac can then switch
    // the charger. Only touch devices report, so a desktop browser looking
    // at the board doesn't pass off the Mac's battery as the tablet's.
    // A design on a second device (the Pocket board on the phone) sets
    // <html data-battery-report="off">: /api/status has one tablet slot,
    // and the phone must not overwrite the Fire's reading in it.
    function watchBattery() {
        if (document.documentElement.dataset.batteryReport === 'off') return;
        if (!(navigator.maxTouchPoints > 0)) return;
        if (!navigator.getBattery) { post('tablet_battery?supported=0').catch(() => {}); return; }
        navigator.getBattery().then(b => {
            const send = () => {
                const level = Math.round(b.level * 100);
                setText('batt', 'BAT ' + level + '%' + (b.charging ? '+' : ''));
                // The page's size in CSS pixels goes along too: it is what a
                // design actually has to fit, and it is not the panel's 1280x800.
                const screen = window.innerWidth + 'x' + window.innerHeight + 'x' + (Math.round((window.devicePixelRatio || 1) * 100) / 100);
                post('tablet_battery?supported=1&level=' + level + '&charging=' + (b.charging ? 1 : 0) + '&screen=' + screen).catch(() => {});
            };
            b.addEventListener('levelchange', send);
            b.addEventListener('chargingchange', send);
            setInterval(send, 60 * 1000);
            send();
        }).catch(() => { post('tablet_battery?supported=0').catch(() => {}); });
    }

    // ------------------------------------------------------------ self-update
    // Every page load already gets the latest files (they are served no-store),
    // but a board on a wall tablet is loaded once and then left for weeks.
    // /api/status carries a version of the board files on disk; the first one
    // this page sees is the one it was loaded with, and when it changes the
    // page reloads itself. It waits while the mic is live, a call is on or the
    // talk key is held, so a reload never lands in the middle of one, and it
    // will not reload twice within 20 seconds, so a bad version cannot loop.
    function checkVersion(v) {
        if (!v) return;
        if (!state.version) { state.version = v; return; }
        if (v === state.version) return;
        if (talkHeld() || document.body.classList.contains('live') || state.inCall) return;
        // The guard lives in sessionStorage. If that is refused there is no
        // way to remember a reload, so do not reload at all rather than risk a loop.
        try {
            const last = +sessionStorage.getItem('gsReloadAt') || 0;
            if (Date.now() - last < 20000) return;
            sessionStorage.setItem('gsReloadAt', String(Date.now()));
            if (sessionStorage.getItem('gsReloadAt') === null) return;
        } catch (e) { return; }
        setText('linkText', 'UPDATING');
        location.reload();
    }

    // ------------------------------------------------------------ poll loop
    // One request at a time, aborted if it hangs, so a slow Mac can't stack
    // requests into a "link lost" of its own making.
    let inFlight = false;
    function poll() {
        if (inFlight) return;
        inFlight = true;
        const ctl = new AbortController();
        const kill = setTimeout(() => ctl.abort(), 4000);
        fetch('/api/status', { signal: ctl.signal })
            .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
            .then(d => {
                state.fails = 0;
                document.body.classList.remove('lost');
                checkVersion(d.version);
                // The link text also carries calendar trouble, so it shows on every
                // design: the helper has stopped writing, or the push to GeekSuite
                // is being refused or failing. body.syncbad lets a design colour it.
                const nu = d.nextUp || {}, sy = nu.sync || {};
                const trouble = nu.helperDown ? 'HELPER DOWN' : sy.ownerKnown === false ? 'OWNER UNKNOWN' : sy.state === 'refused' ? 'SYNC ' + (sy.code || 'REFUSED') : sy.state === 'failed' ? 'SYNC FAILED' : '';
                setText('linkText', trouble || 'LINKED');
                document.body.classList.toggle('syncbad', !!trouble);
                // A held push-to-talk owns the mic display until it is released.
                if (!talkHeld()) setMic(d.micMuted);
                setCam(d.camera && d.camera.inUse);
                renderAudio(d.audio);
                renderPlayer(d.spotify);
                renderSignals(d.attention);
                renderWeather(d.weather);
                if (d.nextUp && d.nextUp.schedule) state.schedule = d.nextUp.schedule;
                // On a call or not (an app holds the mic or camera). Undefined
                // when the Mac does not report it.
                const inCall = d.idle && typeof d.idle.inCall === 'boolean' ? d.idle.inCall : undefined;
                if (inCall && !state.inCall) state.callSince = Date.now();
                state.inCall = inCall;
                draw();
            })
            .catch(() => {
                if (++state.fails >= 3) { document.body.classList.add('lost'); setText('linkText', 'LINK LOST'); }
            })
            .finally(() => { clearTimeout(kill); inFlight = false; });
    }
    B.poll = poll;

    // Call once, after the design has set Board.render.
    // ------------------------------------------------------------ v2 stage
    // The reactive layout shared by the v2 designs. B.stage(now) works out
    // which situation you are in, sets body[data-mode], and fills whichever
    // of the ids below the design has. A design supplies the markup and the
    // look; it never repeats this logic. Returns { mode, ag, today }.
    //
    //   mode  free  between meetings        soon  five minutes out, or an
    //         live  on a call                     accepted meeting you are late for
    //         eod   nothing left today
    //   The calendar says what is scheduled; ag.inCall says whether you
    //   joined. Not on a call, an accepted meeting under ten minutes old is
    //   ag.late (a late JOIN); a tentative or older one goes to ag.skipped
    //   and the board carries on as if free. On a call with nothing
    //   scheduled is "live", counting up. If the Mac does not report inCall,
    //   the calendar alone decides.
    //
    //   free  #freeLabel #freeFor #freeUntil #fNow #nTitle #nWhen #nWho #nTags
    //         #nAlso #nThenLabel #nRows #nJoin #dayTrack #dayHours
    //   soon  #soonLabel #soonIn #sTitle #sWho #sTags #sAlso #sJoin
    //   live  #mLive(.closing) #liveLabel #left #prog #lTitle #lWho #lAlso
    //         #lJoin #after(.hard) #aLabel #aTitle #aWhen #aWho #aTags #aJoin
    //   eod   #eodToday #tomLabel #tFirst #tCount #tHours #tGap #tRows
    //   any   #dDate #dCount #dBooked #dGap #dRows #dayTrack #dayHours
    //   Generated markup to style: .go (JOIN buttons), .tag.warn / .tag.soft,
    //   .row (b, span, em), .also (.txt with b and i, and a .go), .nojoin,
    //   and in #dayTrack: .ev (.tent .cur .nxt .l0 .l1), .past, .now.
    const MIN = 60e3, SOON = 5 * MIN, LATE_WINDOW = 10 * MIN, BACK_TO_BACK = 5 * MIN, EOD_HOUR = 15;
    const sameDay = (a, b) => a.toDateString() === b.toDateString();
    const T = (e) => new Date(e.start).getTime(), E = (e) => new Date(e.end).getTime();
    const H = (id, html) => setHTML($(id), html);
    const flag = (id, c, on) => { const el = $(id); if (el && el.classList.contains(c) !== !!on) el.classList.toggle(c, !!on); };
    const dayTime = (e, now) => { const d = new Date(e.start); return (sameDay(d, now) ? '' : d.toLocaleDateString([], { weekday: 'short' }) + ' ') + B.tf(d); };
    const when = (e, now) => dayTime(e, now) + ' – ' + B.tf(new Date(e.end));
    // A length of time ("47 min", "2h 10m"), as opposed to B.countdown's clock.
    B.span = (ms) => { const m = Math.max(0, Math.round(ms / MIN)); return m < 60 ? [m, 'min'] : [Math.floor(m / 60) + 'h' + (m % 60 ? ' ' + pad(m % 60) : ''), m % 60 ? 'm' : '']; };
    B.spanText = (ms) => { const s = B.span(ms); return s.join(s[1] === 'min' ? ' ' : ''); };
    const first = (n) => String(n).split(/[ ,]/)[0];
    // Who is in it (HTML). Only the calendar helper supplies people.
    B.who = (e) => {
        const p = e && e.people;
        if (!p || !p.names) return e && e.organizer ? 'From <b>' + esc(e.organizer) + '</b>' : '';
        if (p.count <= 1) return 'Just you';
        if (p.count === 2 && p.names.length === 1) return '1:1 with <b>' + esc(p.names[0]) + '</b>';
        const shown = p.names.slice(0, 4).map(first), more = p.count - 1 - shown.length;
        const org = e.organizer && !e.mine ? '<b>' + esc(e.organizer) + '</b> · ' : e.mine ? '<b>Yours</b> · ' : '';
        return org + p.count + ' people: ' + esc(shown.join(', ')) + (more > 0 ? ' +' + more : '');
    };
    const tags = (e) => {
        if (!e) return '';
        let h = '';
        if (e.tentative) h += '<span class="tag warn">Not accepted</span>';
        if (e.people && e.people.count > 2 && e.people.accepted + e.people.tentative <= 1) h += '<span class="tag soft">No one has accepted</span>';
        if (e.meeting === false) h += '<span class="tag soft">No link</span>';
        return h;
    };
    const joinBtn = (e, now, text) => B.joinable(e, now) ? '<button class="go" data-join="' + esc(e.joinURL) + '">' + (text || 'JOIN') + '</button>' : '';
    // Another meeting at the same time, and a way into it. Rebuilt only when
    // the clash itself changes, so its JOIN survives the tick.
    const also = (id, list, now, label) => {
        const o = list && list[0];
        if (!o) { H(id, ''); return; }
        const more = list.length > 1 ? ' +' + (list.length - 1) + ' more' : '';
        H(id, '<span class="txt"><b>' + (label || 'Double booked') + '</b><i>' + esc(o.title || 'Untitled') + '</i> · ' + esc(B.tf(new Date(o.start))) + (o.tentative ? ' · not accepted' : ' · accepted') + more + '</span>' +
            (B.joinable(o, now) ? '<button class="go" data-join="' + esc(o.joinURL) + '">JOIN THAT</button>' : ''));
    };
    const rowsHTML = (evs, now) => evs.map(e => '<div class="row"><b>' + esc(dayTime(e, now)) + '</b><span>' + esc(e.title || 'Untitled') + '</span><em>' + (e.tentative ? 'not accepted' : e.people && e.people.count > 1 ? e.people.count + ' people' : '') + '</em></div>').join('');

    // For designs that lay out their own stage: the same pieces B.stage uses.
    B.tags = tags; B.joinBtn = joinBtn; B.also = also;

    function stageFree(now, ag, today) {
        const nxt = ag.nxt, t = now.getTime();
        if (nxt && sameDay(new Date(nxt.start), now)) {
            const s = B.span(ag.until);
            setText('freeLabel', 'Free for');
            H('freeFor', s[0] + '<small>' + s[1] + '</small>');
            setText('freeUntil', 'until ' + B.tf(new Date(nxt.start)));
        } else {
            setText('freeLabel', 'Free');
            H('freeFor', 'all day');
            setText('freeUntil', today.length ? 'Nothing else today' : 'Nothing on the calendar today');
        }
        also('fNow', ag.skipped, now, 'On now, not joined');
        setText('nTitle', nxt ? (nxt.title || 'Untitled') : 'Nothing coming up');
        setText('nWhen', nxt ? when(nxt, now) + ' · ' + B.spanText(E(nxt) - T(nxt)) : '');
        H('nWho', B.who(nxt));
        H('nTags', tags(nxt));
        also('nAlso', ag.nxtAlso, now);
        H('nJoin', nxt ? joinBtn(nxt, now, 'JOIN EARLY') : '');
        const rest = ag.evs.filter(e => e !== nxt && T(e) > t).slice(0, 3);
        if ($('nThenLabel')) $('nThenLabel').style.display = rest.length ? '' : 'none';
        H('nRows', rowsHTML(rest, now));
    }

    // The day at a glance, in every mode: #dDate #dCount #dBooked #dGap (the
    // longest clear run left between now and 5pm), #dRows (what follows the
    // meeting in focus), and the strip in #dayTrack / #dayHours.
    function stageDay(now, ag, today) {
        const t = now.getTime(), focus = ag.cur || ag.late || ag.nxt, nxt = ag.nxt;
        setText('dDate', now.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' }));
        setText('dCount', String(today.length));
        setText('dBooked', B.spanText(today.reduce((a, e) => a + (E(e) - T(e)), 0)));
        let p = Math.max(t, new Date(now).setHours(9, 0, 0, 0)), gap = 0;
        const end = new Date(now).setHours(17, 0, 0, 0);
        today.filter(e => E(e) > p).forEach(e => { gap = Math.max(gap, Math.min(T(e), end) - p); p = Math.max(p, E(e)); });
        setText('dGap', B.spanText(Math.max(0, gap, end - p)));
        H('dRows', rowsHTML(ag.evs.filter(e => e !== focus && T(e) > t).slice(0, 4), now));

        // The day as a strip: 8a to 6p, wider if a meeting falls outside.
        const track = $('dayTrack');
        if (!track) return;
        const midnight = new Date(now).setHours(0, 0, 0, 0);
        let h0 = 8, h1 = 18;
        today.forEach(e => { h0 = Math.min(h0, new Date(e.start).getHours()); h1 = Math.max(h1, Math.ceil((E(e) - midnight) / 3600e3)); });
        h0 = Math.min(h0, now.getHours()); h1 = Math.min(24, Math.max(h1, now.getHours() + 1));
        const d0 = midnight + h0 * 3600e3, len = (h1 - h0) * 3600e3, pct = (ms) => (Math.max(0, Math.min(1, (ms - d0) / len)) * 100).toFixed(2);
        const key = today.map(e => e.start + e.end).join() + h0 + h1 + (focus ? focus.start : '') + (ag.cur ? 'c' : '') + Math.floor(t / MIN);
        if (track._k === key) return;
        track._k = key;
        const hit = (a, b) => a !== b && T(a) < E(b) && E(a) > T(b), lane = new Map();
        today.forEach((e, i) => { if (today.some(o => hit(e, o))) lane.set(e, today.slice(0, i).some(o => hit(e, o) && lane.get(o) === 0) ? 1 : 0); });
        track.innerHTML = today.map(e => '<div class="ev' + (lane.has(e) ? ' l' + lane.get(e) : '') + (e.tentative ? ' tent' : '') + (e === ag.cur || e === ag.late ? ' cur' : e === nxt ? ' nxt' : '') + '" style="left:' + pct(T(e)) + '%;width:' + (pct(E(e)) - pct(T(e))).toFixed(2) + '%"></div>').join('') +
            '<div class="past" style="width:' + pct(t) + '%"></div><div class="now" style="left:' + pct(t) + '%"></div>';
        let hrs = '';
        for (let h = h0; h <= h1; h += (h1 - h0 > 12 ? 2 : 1)) hrs += '<span style="left:' + ((h - h0) / (h1 - h0) * 100).toFixed(2) + '%">' + ((h % 12) || 12) + (h < 12 || h === 24 ? 'a' : 'p') + '</span>';
        if ($('dayHours')) $('dayHours').innerHTML = hrs;
    }

    function stageSoon(now, ag) {
        const e = ag.late || ag.nxt;
        setText('soonLabel', ag.late ? 'Started, not joined' : 'Starts in');
        setText('soonIn', ag.late ? B.countdown(now.getTime() - T(e)) : B.countdown(ag.until));
        setText('sTitle', e.title || 'Untitled');
        H('sWho', B.who(e));
        H('sTags', tags(e));
        also('sAlso', ag.late ? ag.curAlso : ag.nxtAlso, now);
        H('sJoin', joinBtn(e, now) || '<div class="nojoin">No meeting link on this one</div>');
    }

    function stageLive(now, ag) {
        const cur = ag.cur, nxt = ag.nxt, bar = $('prog');
        flag('mLive', 'closing', !!cur && ag.closing);
        if (!cur) {
            // On a call with nothing scheduled: count up instead of down.
            setText('liveLabel', 'On a call');
            setText('left', B.countdown(ag.callSince ? now.getTime() - ag.callSince : 0));
            if (bar) bar.style.width = '0%';
            setText('lTitle', 'Nothing scheduled');
            H('lWho', '');
            also('lAlso', ag.skipped, now, 'On the calendar now');
            H('lJoin', '');
            flag('after', 'hard', false);
            setText('aLabel', nxt ? 'Next in ' + B.spanText(ag.until) : 'Then free');
            setText('aTitle', nxt ? (nxt.title || 'Untitled') : 'Nothing coming up');
            setText('aWhen', nxt ? when(nxt, now) : '');
            H('aWho', B.who(nxt));
            H('aTags', tags(nxt));
            H('aJoin', nxt && ag.until <= SOON ? joinBtn(nxt, now, 'JOIN NEXT') : '');
            return;
        }
        setText('liveLabel', ag.closing ? 'Wrap up' : 'Time left');
        setText('left', B.countdown(ag.left));
        if (bar) bar.style.width = ((1 - ag.frac) * 100).toFixed(1) + '%';
        setText('lTitle', cur.title || 'Untitled');
        H('lWho', B.who(cur));
        also('lAlso', ag.curAlso, now);
        H('lJoin', now.getTime() - T(cur) < LATE_WINDOW ? joinBtn(cur, now, 'JOIN NOW') : '');
        // What comes after: a hard stop if the next one starts within five
        // minutes of this one ending, otherwise how long the gap is.
        const gap = nxt ? T(nxt) - E(cur) : Infinity, hard = gap <= BACK_TO_BACK;
        flag('after', 'hard', hard);
        setText('aLabel', hard ? 'Hard stop · back to back' : nxt && sameDay(new Date(nxt.start), now) ? 'Then ' + B.spanText(gap) + ' free' : 'Then free');
        setText('aTitle', nxt ? (nxt.title || 'Untitled') : 'Nothing after this');
        setText('aWhen', nxt ? when(nxt, now) : '');
        H('aWho', B.who(nxt));
        H('aTags', tags(nxt));
        H('aJoin', hard ? joinBtn(nxt, now, 'JOIN NEXT') : '');
    }

    function stageEod(now, ag, today) {
        const done = today.filter(e => E(e) <= now.getTime());
        setText('eodToday', done.length ? done.length + ' meeting' + (done.length > 1 ? 's' : '') + ', ' + B.spanText(done.reduce((a, e) => a + (E(e) - T(e)), 0)) + ' in them' : 'No meetings today');
        // The next day that has anything on it.
        const later = ag.evs.filter(e => T(e) > now.getTime() && !sameDay(new Date(e.start), now));
        const day = later.length ? new Date(later[0].start) : null;
        const evs = day ? later.filter(e => sameDay(new Date(e.start), day)) : [];
        setText('tomLabel', !day ? 'Coming up' : sameDay(day, new Date(now.getTime() + 86400e3)) ? 'Tomorrow' : day.toLocaleDateString([], { weekday: 'long' }));
        setText('tFirst', evs.length ? B.tf(new Date(evs[0].start)) : '–');
        setText('tCount', evs.length ? String(evs.length) : '–');
        setText('tHours', evs.length ? B.spanText(evs.reduce((a, e) => a + (E(e) - T(e)), 0)) : '–');
        // Longest clear run between 9 and 5.
        let gap = 0;
        if (day) {
            let p = new Date(day).setHours(9, 0, 0, 0);
            const end = new Date(day).setHours(17, 0, 0, 0);
            evs.forEach(e => { gap = Math.max(gap, Math.min(T(e), end) - p); p = Math.max(p, E(e)); });
            gap = Math.max(gap, end - p);
        }
        setText('tGap', day ? B.spanText(gap) : '–');
        H('tRows', rowsHTML(evs.slice(0, 5), new Date(8640000000000000)));
    }

    B.stage = function (now) {
        const ag = B.agenda(now);
        const today = ag.evs.filter(e => sameDay(new Date(e.start), now));
        const moreToday = ag.nxt && sameDay(new Date(ag.nxt.start), now);
        ag.skipped = [];
        ag.late = null;
        if (ag.cur && ag.inCall === false) {
            if (!ag.cur.tentative && now.getTime() - T(ag.cur) < LATE_WINDOW) ag.late = ag.cur;
            else ag.skipped = [ag.cur].concat(ag.curAlso);
            ag.cur = undefined;
        }
        const mode = ag.cur || ag.inCall ? 'live' : ag.late || (ag.nxt && ag.until <= SOON) ? 'soon' : !moreToday && !ag.skipped.length && now.getHours() >= EOD_HOUR ? 'eod' : 'free';
        const was = document.body.getAttribute('data-mode-set');
        if (was !== mode) {
            document.body.setAttribute('data-mode', mode);
            document.body.setAttribute('data-mode-set', mode);
            // A change of mode is a change of state: designs that style
            // body.glitch flicker. Not on the first paint.
            if (was) B.glitch();
        }
        if (mode === 'live') stageLive(now, ag);
        else if (mode === 'soon') stageSoon(now, ag);
        else if (mode === 'eod') stageEod(now, ag, today);
        else stageFree(now, ag, today);
        stageDay(now, ag, today);
        return { mode, ag, today };
    };

    B.start = function () {
        const segs = $('segs');
        if (segs) segs.innerHTML = new Array(VOL_SEGS + 1).join('<s></s>');
        buildSheets();
        wireMicCam();
        wireTalk();
        wireTaps();
        wireCall();
        // The clock ticks every second whether or not the Mac answers; a
        // hidden page can't show anything, so it doesn't ask.
        setInterval(() => { draw(); if (!document.hidden) poll(); }, 1000);
        watchBattery();
        if ($('agents')) { setInterval(pollAgents, AG_POLL_MS); pollAgents(); }
        setInterval(shiftBoard, SHIFT_MS);
        shiftBoard();
        window.addEventListener('resize', draw);
        document.addEventListener('visibilitychange', () => { if (!document.hidden) { poll(); pollAgents(); } });
        draw();
        poll();
    };

    return B;
})();
