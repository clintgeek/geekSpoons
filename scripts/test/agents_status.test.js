// Tests for agents_status.js against stub bridges on loopback.
// Run: node --test "scripts/test/*.test.js"
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { pathToFileURL } = require('url');
const { parseSpec, readToken, collect } = require('../agents_status.js');

const FIX = path.join(__dirname, '..', 'fixtures', 'agents');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'));
const TOKEN = 'made-up-token-for-tests-0123456789';

// A stub bridge. handler(req, res) or a status object to serve fresh.
function stub(t, answer) {
    return new Promise((resolve) => {
        const seen = [];
        const srv = http.createServer((req, res) => {
            seen.push(req);
            if (typeof answer === 'function') return answer(req, res);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(Object.assign({}, answer, { generated_at: Date.now() / 1000 })));
        });
        srv.listen(0, '127.0.0.1', () => {
            t.after(() => { srv.closeAllConnections(); srv.close(); });
            resolve({ url: 'http://127.0.0.1:' + srv.address().port + '/status', seen });
        });
    });
}
function tmpFile(t, text, mode) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-test-'));
    const file = path.join(dir, 'token');
    fs.writeFileSync(file, text, { mode });
    fs.chmodSync(file, mode);
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return file;
}
// A port nothing listens on.
function deadPort() {
    return new Promise((resolve) => {
        const s = http.createServer();
        s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
}

test('parseSpec', () => {
    assert.deepStrictEqual(parseSpec('mac|http://127.0.0.1:8377/status'), { name: 'mac', label: 'Mac', url: 'http://127.0.0.1:8377/status', tokenFile: '' });
    assert.strictEqual(parseSpec('server|https://h:1/status|~/.config/x.token').tokenFile, '~/.config/x.token');
    for (const bad of ['', 'mac', 'mac|', 'Mac|http://x', 'mac|ftp://x', 'mac|x', '|http://x', 'a b|http://x', 'mac|http://x|f|extra', null]) {
        assert.strictEqual(parseSpec(bad), null, String(bad));
    }
});

test('two bridges answer: merged', async (t) => {
    const a = await stub(t, fixture('bridge-waiting.json'));
    const b = await stub(t, fixture('bridge-quiet.json'));
    const out = await collect(['mac|' + a.url, 'server|' + b.url]);
    assert.deepStrictEqual(out.machines.map(m => [m.name, m.state, m.detail]), [['mac', 'ok', null], ['server', 'ok', null]]);
    assert.strictEqual(out.waits.length, 2);
    assert.deepStrictEqual(out.unknown, []);
});

test('one bridge unreachable: unknown with a reason, the other still read', async (t) => {
    const a = await stub(t, fixture('bridge-waiting.json'));
    const out = await collect(['mac|' + a.url, 'server|http://127.0.0.1:' + (await deadPort()) + '/status']);
    assert.deepStrictEqual(out.unknown, ['server']);
    assert.deepStrictEqual([out.machines[1].state, out.machines[1].reason, out.machines[1].detail], ['unknown', 'unreachable', 'refused']);
    assert.strictEqual(out.waits.length, 2);
});

test('a bridge that accepts and never answers times out and does not hold up the rest', async (t) => {
    const slow = await stub(t, () => { /* say nothing */ });
    const a = await stub(t, fixture('bridge-waiting.json'));
    const started = Date.now();
    const out = await collect(['server|' + slow.url, 'mac|' + a.url], { timeoutMs: 300 });
    assert.ok(Date.now() - started < 2000);
    assert.deepStrictEqual([out.machines[0].state, out.machines[0].detail], ['unknown', 'timeout']);
    assert.strictEqual(out.machines[1].state, 'ok');
});

test('a bridge whose answer is old is unknown (stale)', async (t) => {
    const old = await stub(t, (req, res) => { res.writeHead(200); res.end(JSON.stringify(Object.assign(fixture('bridge-waiting.json'), { generated_at: Date.now() / 1000 - 600 }))); });
    const out = await collect(['server|' + old.url]);
    assert.deepStrictEqual([out.machines[0].state, out.machines[0].reason], ['unknown', 'stale']);
    assert.deepStrictEqual(out.waits, []);
});

test('errors, redirects and junk are unknown, never empty', async (t) => {
    const cases = {
        'http 401': (req, res) => { res.writeHead(401); res.end(); },
        'http 500': (req, res) => { res.writeHead(500); res.end('boom'); },
        'http 302': (req, res) => { res.writeHead(302, { Location: 'http://127.0.0.1:1/elsewhere' }); res.end(); },
        'bad json': (req, res) => { res.writeHead(200); res.end('<html>not json</html>'); },
        'answer too large': (req, res) => { res.writeHead(200); res.end('"' + 'x'.repeat(400 * 1024) + '"'); },
    };
    for (const [detail, handler] of Object.entries(cases)) {
        const s = await stub(t, handler);
        const out = await collect(['server|' + s.url]);
        assert.deepStrictEqual([out.machines[0].state, out.machines[0].detail], ['unknown', detail], detail);
        assert.deepStrictEqual(out.unknown, ['server'], detail);
    }
    const s = await stub(t, (req, res) => { res.writeHead(200); res.end('{"agents": "nope"}'); });
    const out = await collect(['server|' + s.url]);
    assert.deepStrictEqual([out.machines[0].state, out.machines[0].reason], ['unknown', 'malformed']);
});

test('bearer token: sent to the bridge that has one, only to that one, and never in the output', async (t) => {
    const guarded = await stub(t, (req, res) => {
        if (req.headers.authorization !== 'Bearer ' + TOKEN) { res.writeHead(401); return res.end(); }
        res.writeHead(200);
        res.end(JSON.stringify(Object.assign(fixture('bridge-waiting.json'), { generated_at: Date.now() / 1000 })));
    });
    const open = await stub(t, fixture('bridge-quiet.json'));
    const file = tmpFile(t, TOKEN + '\n', 0o600);
    const out = await collect(['server|' + guarded.url + '|' + file, 'mac|' + open.url]);
    assert.strictEqual(out.machines[0].state, 'ok');
    assert.strictEqual(open.seen[0].headers.authorization, undefined);
    const text = JSON.stringify(out);
    assert.ok(!text.includes(TOKEN));
    assert.ok(!text.includes(file));

    const none = await collect(['server|' + guarded.url]);
    assert.deepStrictEqual([none.machines[0].state, none.machines[0].detail], ['unknown', 'http 401']);
});

test('a token file others can read, or that is missing or empty, is refused and nothing is sent', async (t) => {
    const s = await stub(t, fixture('bridge-quiet.json'));
    const loose = tmpFile(t, TOKEN, 0o644);
    const empty = tmpFile(t, '\n', 0o600);
    const cases = [[loose, 'token file not mode 600'], [empty, 'token file empty'], [loose + '-missing', 'token file missing']];
    for (const [file, detail] of cases) {
        const out = await collect(['server|' + s.url + '|' + file]);
        assert.deepStrictEqual([out.machines[0].state, out.machines[0].detail], ['unknown', detail]);
        assert.ok(!JSON.stringify(out).includes(TOKEN));
    }
    assert.strictEqual(s.seen.length, 0);
    assert.throws(() => readToken(loose), /mode 600/);
});

test('fixtures: read from disk and brought up to now, ages kept', async () => {
    const now = 1900000000;
    const out = await collect(['mac|' + pathToFileURL(path.join(FIX, 'bridge-waiting.json')).href, 'server|' + pathToFileURL(path.join(FIX, 'bridge-many.json')).href,
        'gone|' + pathToFileURL(path.join(FIX, 'no-such-file.json')).href], { now });
    assert.deepStrictEqual(out.machines.map(m => [m.name, m.state]), [['mac', 'ok'], ['server', 'ok'], ['gone', 'unknown']]);
    assert.strictEqual(out.waits.length, 14);
    const migration = out.waits.find(w => /migration/.test(w.question));
    assert.strictEqual(now - migration.since, 3600);
});

test('nobody waiting anywhere', async (t) => {
    const a = await stub(t, fixture('bridge-quiet.json'));
    const b = await stub(t, { agents: [] });
    const out = await collect(['mac|' + a.url, 'server|' + b.url]);
    assert.deepStrictEqual(out.waits, []);
    assert.deepStrictEqual(out.unknown, []);
});

test('a config entry that cannot be read is a machine we are blind to, and is not echoed', async (t) => {
    const a = await stub(t, fixture('bridge-quiet.json'));
    const out = await collect(['mac|' + a.url, 'server=/Users/someone/secret-path']);
    assert.deepStrictEqual(out.unknown, ['config-1']);
    assert.strictEqual(out.machines[1].detail, 'bad config entry');
    assert.ok(!JSON.stringify(out).includes('secret-path'));
});

test('no bridges configured: an empty, valid answer', async () => {
    const out = await collect([]);
    assert.deepStrictEqual([out.machines, out.waits, out.unknown], [[], [], []]);
});
