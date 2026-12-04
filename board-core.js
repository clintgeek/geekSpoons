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
        setText('wx', (!w || !w.available) ? '' : (w.temp || '') + '° ' + (w.condition || '') + (w.rainChance ? ' · ' + w.rainChance + '% RAIN' : ''));
    }

    function draw() {
        const now = new Date();
        setText('date', now.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }));
        try { B.render(now); } catch (err) { console.log('render failed:', err); }
        watchAgenda(now);
    }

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
    function watchBattery() {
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
                setText('linkText', 'LINKED');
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
        setInterval(shiftBoard, SHIFT_MS);
        shiftBoard();
        window.addEventListener('resize', draw);
        document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
        draw();
        poll();
    };

    return B;
})();
