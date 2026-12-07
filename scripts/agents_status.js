#!/usr/bin/env node
// agents_status.js -- ask each zulip-bridge who is waiting on the owner, and
// print one merged JSON object. Run by agents.lua every few seconds; the
// boards read the result from /api/agents and never talk to a bridge.
//
//   node agents_status.js '<name>|<url>[|<token file>]' ...
//
//   name        machine id: lowercase letters, digits, hyphen (e.g. mac, server)
//   url         the bridge's status address, http:// or https://
//               file:///path.json is a fixture: it is read from disk and its
//               clock is moved so it reads as generated just now
//   token file  optional: a mode-600 file holding the bearer token that bridge
//               wants. The token is sent to that bridge only and is never
//               printed, logged or put in the output.
//
// The rule this exists to keep: blind is not green. A bridge that cannot be
// read comes out as "unknown" (agents_merge.js), never as "nobody waiting".
'use strict';
const fs = require('fs');
const os = require('os');
const http = require('http');
const https = require('https');
const { fileURLToPath } = require('url');
const { merge } = require('./agents_merge.js');

const TIMEOUT_MS = 4000;
const MAX_BYTES = 256 * 1024;
const MAX_AGE_SECS = 90;

// 'name|url|tokenfile' -> { name, label, url, tokenFile }, or null if unusable.
function parseSpec(spec) {
    const parts = String(spec || '').split('|').map(s => s.trim());
    const name = parts[0], url = parts[1], tokenFile = parts[2] || '';
    if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(name || '')) return null;
    if (!/^(https?|file):\/\//.test(url || '')) return null;
    if (parts.length > 3) return null;
    return { name, label: name.charAt(0).toUpperCase() + name.slice(1), url, tokenFile };
}

const expandHome = (p) => (p === '~' || p.startsWith('~/')) ? os.homedir() + p.slice(1) : p;

// The token, or a thrown Error whose message is safe to show.
function readToken(file) {
    let st;
    try { st = fs.statSync(expandHome(file)); } catch (e) { throw new Error('token file missing'); }
    if (!st.isFile()) throw new Error('token file missing');
    // Readable by nobody but its owner, as the bridge itself insists.
    if (st.mode & 0o077) throw new Error('token file not mode 600');
    const token = fs.readFileSync(expandHome(file), 'utf8').trim();
    if (!token || /[\r\n]/.test(token)) throw new Error('token file empty');
    return token;
}

function parseJSON(text) {
    try { return { ok: true, status: JSON.parse(text), error: null }; }
    catch (e) { return { ok: false, status: null, error: 'bad json' }; }
}

// A fixture stands in for a bridge that answers right now: every time in it
// moves by the same amount, so a wait that was an hour old stays an hour old.
function readFixture(url, now) {
    let text;
    try { text = fs.readFileSync(fileURLToPath(url), 'utf8'); }
    catch (e) { return { ok: false, status: null, error: 'fixture unreadable' }; }
    const r = parseJSON(text);
    const s = r.status;
    if (r.ok && s && typeof s === 'object' && typeof s.generated_at === 'number') {
        const shift = now - s.generated_at;
        s.generated_at = now;
        (Array.isArray(s.agents) ? s.agents : []).forEach(a => {
            (a && Array.isArray(a.waits) ? a.waits : []).forEach(w => {
                if (w && typeof w.since === 'number') w.since += shift;
            });
        });
    }
    return r;
}

// GET the url. Resolves, never rejects: { ok, status, error }.
function httpGet(url, token, timeoutMs) {
    return new Promise((resolve) => {
        let done = false;
        const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
        const fail = (error) => finish({ ok: false, status: null, error });
        let req;
        // One deadline for the whole exchange, so a bridge that accepts the
        // connection and then says nothing cannot hold the poll open.
        const timer = setTimeout(() => { fail('timeout'); if (req) req.destroy(); }, timeoutMs);
        try {
            const headers = { Accept: 'application/json' };
            if (token) headers.Authorization = 'Bearer ' + token;
            req = (url.startsWith('https:') ? https : http).get(url, { headers }, (res) => {
                // A redirect is not followed: the token goes to the address
                // in the config and nowhere else.
                if (res.statusCode !== 200) { res.resume(); fail('http ' + res.statusCode); return; }
                const chunks = [];
                let size = 0;
                res.on('data', (c) => {
                    size += c.length;
                    if (size > MAX_BYTES) { fail('answer too large'); req.destroy(); return; }
                    chunks.push(c);
                });
                res.on('end', () => finish(parseJSON(Buffer.concat(chunks).toString('utf8'))));
                res.on('error', () => fail('read failed'));
            });
            req.on('error', (e) => fail(e && e.code === 'ECONNREFUSED' ? 'refused' : 'unreachable'));
        } catch (e) {
            fail('bad address');
        }
    });
}

async function fetchBridge(bridge, opts) {
    const base = { name: bridge.name, label: bridge.label };
    if (bridge.url.startsWith('file:')) return Object.assign(base, readFixture(bridge.url, opts.now));
    let token = '';
    if (bridge.tokenFile) {
        try { token = readToken(bridge.tokenFile); }
        catch (e) { return Object.assign(base, { ok: false, status: null, error: e.message }); }
    }
    return Object.assign(base, await httpGet(bridge.url, token, opts.timeoutMs || TIMEOUT_MS));
}

// specs: the command-line arguments. opts: { now, maxAge, timeoutMs }, all optional.
async function collect(specs, opts) {
    opts = Object.assign({ now: Date.now() / 1000, maxAge: MAX_AGE_SECS }, opts);
    const bridges = [], bad = [];
    (specs || []).forEach(s => { const b = parseSpec(s); if (b) bridges.push(b); else bad.push(s); });
    const results = await Promise.all(bridges.map(b => fetchBridge(b, opts)));
    const out = merge(results, { now: opts.now, maxAge: opts.maxAge });
    // Why a machine is unknown, for whoever is reading /api/agents with curl.
    // These are this file's own words (timeout, refused, http 401), never a
    // bridge's text.
    out.machines.forEach(m => {
        const r = results.find(x => x.name === m.name);
        m.detail = (r && r.error) || null;
    });
    // A config entry that could not be understood is a machine we are blind
    // to as well. Its text is not echoed: a mistyped entry could hold a path.
    bad.forEach((_, i) => {
        const name = 'config-' + (i + 1);
        out.machines.push({ name, label: 'Config entry ' + (i + 1), state: 'unknown', reason: 'unreachable',
            agents: null, waiting: null, running: null, queued: null, detail: 'bad config entry' });
        out.unknown.push(name);
    });
    return out;
}

module.exports = { parseSpec, readToken, readFixture, httpGet, fetchBridge, collect };

if (require.main === module) {
    collect(process.argv.slice(2))
        .then(out => { process.stdout.write(JSON.stringify(out) + '\n'); })
        .catch(e => { process.stderr.write('agents_status failed: ' + (e && e.message) + '\n'); process.exit(1); });
}
