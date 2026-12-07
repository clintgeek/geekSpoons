// Acceptance tests for agents_merge.js, written from the contract and not
// from the code. Run: node --test "scripts/test/*.test.js"
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { merge } = require('../agents_merge.js');

const NOW = 1796608800;
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'agents', name), 'utf8'));
const ok = (name, status) => ({ name, label: name[0].toUpperCase() + name.slice(1), ok: true, error: null, status });
const down = (name, error) => ({ name, label: name, ok: false, error: error || 'timeout', status: null });
const wait = (o) => Object.assign({ kind: 'declared', question: 'Go?', channel: 'ops', topic: 'db', direct: false, message_id: 1, since: NOW - 60 }, o);
const bridge = (waits, o) => Object.assign({ generated_at: NOW, agents: [{ name: 'alpha', display: 'Alpha', paused: false, running: 0, queued: 0, waits }] }, o);

test('two bridges: waits merged, declared first, oldest first', () => {
    const out = merge([ok('mac', fixture('bridge-waiting.json')), ok('server', bridge([wait({ since: NOW - 9000, question: 'Oldest?' })]))], { now: NOW });
    assert.strictEqual(out.generated_at, NOW);
    assert.deepStrictEqual(out.unknown, []);
    assert.deepStrictEqual(out.machines.map(m => [m.name, m.state, m.reason, m.agents, m.waiting]), [['mac', 'ok', null, 2, 2], ['server', 'ok', null, 1, 1]]);
    assert.deepStrictEqual(out.waits.map(w => [w.machine, w.kind, w.question]), [
        ['server', 'declared', 'Oldest?'],
        ['mac', 'declared', "Run the migration now or after tonight's backup?"],
        ['mac', 'question', 'Which of the two layouts do you want?'],
    ]);
    const dm = out.waits[2];
    assert.strictEqual(dm.direct, true);
    assert.strictEqual(dm.channel, null);
    assert.strictEqual(dm.topic, null);
    assert.strictEqual(out.waits[1].display, 'Alpha');
    assert.strictEqual(out.waits[1].machineLabel, 'Mac');
    assert.strictEqual(out.machines[0].running, 1);
});

test('one bridge unreachable: unknown, never "nobody waiting"; the other still listed', () => {
    const out = merge([ok('mac', fixture('bridge-waiting.json')), down('server', 'refused')], { now: NOW });
    assert.deepStrictEqual(out.unknown, ['server']);
    const s = out.machines[1];
    assert.deepStrictEqual([s.state, s.reason, s.agents, s.waiting, s.running, s.queued], ['unknown', 'unreachable', null, null, null, null]);
    assert.strictEqual(out.waits.length, 2);
});

test('ok that is not exactly true is unreachable, even with a good-looking status', () => {
    const r = ok('mac', bridge([wait()]));
    r.ok = 1;
    const out = merge([r], { now: NOW });
    assert.strictEqual(out.machines[0].reason, 'unreachable');
    assert.deepStrictEqual(out.waits, []);
});

test('stale: older than maxAge, or from the future; exactly maxAge is fine', () => {
    const at = (t) => merge([ok('mac', bridge([wait()], { generated_at: t }))], { now: NOW, maxAge: 90 });
    assert.strictEqual(at(NOW - 91).machines[0].reason, 'stale');
    assert.deepStrictEqual(at(NOW - 91).waits, []);
    assert.deepStrictEqual(at(NOW - 91).unknown, ['mac']);
    assert.strictEqual(at(NOW + 91).machines[0].reason, 'stale');
    assert.strictEqual(at(NOW - 90).machines[0].state, 'ok');
    assert.strictEqual(at(NOW + 90).machines[0].state, 'ok');
    assert.strictEqual(merge([ok('mac', bridge([], { generated_at: NOW - 91 }))], { now: NOW }).machines[0].reason, 'stale', 'default maxAge is 90');
});

test('none waiting: empty lists, everything ok', () => {
    const out = merge([ok('mac', fixture('bridge-quiet.json')), ok('server', { generated_at: NOW, agents: [] })], { now: NOW });
    assert.deepStrictEqual(out.waits, []);
    assert.deepStrictEqual(out.unknown, []);
    assert.deepStrictEqual(out.machines.map(m => [m.state, m.agents, m.waiting]), [['ok', 1, 0], ['ok', 0, 0]]);
});

test('everything blind', () => {
    const out = merge([down('mac'), down('server')], { now: NOW });
    assert.deepStrictEqual(out.unknown, ['mac', 'server']);
    assert.deepStrictEqual(out.waits, []);
});

test('overflow: twelve waits all come through, in order', () => {
    const out = merge([ok('mac', fixture('bridge-many.json'))], { now: NOW });
    assert.strictEqual(out.waits.length, 12);
    assert.strictEqual(out.machines[0].waiting, 12);
    assert.strictEqual(out.machines[0].queued, 3);
    const kinds = out.waits.map(w => w.kind);
    assert.deepStrictEqual(kinds, kinds.slice().sort(), 'declared sorts before question');
    for (let i = 1; i < out.waits.length; i++) {
        if (out.waits[i].kind === out.waits[i - 1].kind) assert.ok(out.waits[i].since >= out.waits[i - 1].since);
    }
    assert.strictEqual(out.waits.filter(w => w.paused).length, 3);
});

test('ties keep input order', () => {
    const out = merge([ok('mac', bridge([wait({ question: 'a' }), wait({ question: 'b' })])), ok('server', bridge([wait({ question: 'c' })]))], { now: NOW });
    assert.deepStrictEqual(out.waits.map(w => w.question), ['a', 'b', 'c']);
});

test('malformed answers are unknown, and none of their waits leak', () => {
    const good = wait({ question: 'must not appear' });
    const cases = {
        'status null': null,
        'status array': [],
        'status string': 'ok',
        'no generated_at': { agents: [] },
        'generated_at string': { generated_at: String(NOW), agents: [] },
        'generated_at NaN': { generated_at: NaN, agents: [] },
        'agents missing': { generated_at: NOW },
        'agents object': { generated_at: NOW, agents: {} },
        'agent null': { generated_at: NOW, agents: [null] },
        'agent without name': { generated_at: NOW, agents: [{ waits: [good] }] },
        'agent empty name': { generated_at: NOW, agents: [{ name: '', waits: [good] }] },
        'waits not an array': { generated_at: NOW, agents: [{ name: 'a', waits: { 0: good } }] },
        'wait null': bridge([good, null]),
        'wait without since': bridge([good, { question: 'x' }]),
        'wait since string': bridge([good, wait({ since: '5' })]),
        'wait since Infinity': bridge([good, wait({ since: Infinity })]),
        'wait question number': bridge([good, wait({ question: 5 })]),
        'second agent bad': { generated_at: NOW, agents: [{ name: 'a', waits: [good] }, { name: 'b' }] },
    };
    for (const [label, status] of Object.entries(cases)) {
        const out = merge([ok('mac', status)], { now: NOW });
        assert.deepStrictEqual([out.machines[0].state, out.machines[0].reason], ['unknown', 'malformed'], label);
        assert.deepStrictEqual(out.waits, [], label);
        assert.deepStrictEqual(out.unknown, ['mac'], label);
    }
});

test('malformed is checked before stale', () => {
    const out = merge([ok('mac', { generated_at: NOW - 9999, agents: 'x' })], { now: NOW });
    assert.strictEqual(out.machines[0].reason, 'malformed');
});

test('question is cleaned to one plain line of at most 140, and never interpreted', () => {
    const q = (text) => merge([ok('mac', bridge([wait({ question: text })]))], { now: NOW }).waits[0].question;
    assert.strictEqual(q('  line one\nline two\r\n\ttabbed  '), 'line one line two tabbed');
    assert.strictEqual(q('a\u0000b\u0007c\u001bd\u007fe'), 'a b c d e');
    assert.strictEqual(q('x'.repeat(500)).length, 140);
    assert.strictEqual(q(''), '(no question text)');
    assert.strictEqual(q(' \n\t '), '(no question text)');
    assert.strictEqual(q('<b>x</b> & <script>alert(1)</script>'), '<b>x</b> & <script>alert(1)</script>');
    assert.strictEqual(q('**bold** [link](http://x)'), '**bold** [link](http://x)');
});

test('kind, direct, channel, topic, message_id, display fall back as specified', () => {
    const one = (w, agent) => merge([ok('mac', { generated_at: NOW, agents: [Object.assign({ name: 'alpha', waits: [wait(w)] }, agent)] })], { now: NOW }).waits[0];
    assert.strictEqual(one({ kind: 'DECLARED' }).kind, 'question');
    assert.strictEqual(one({ kind: undefined }).kind, 'question');
    assert.strictEqual(one({ kind: 'declared' }).kind, 'declared');
    const d = one({ direct: true, channel: 'ops', topic: 'db' });
    assert.deepStrictEqual([d.direct, d.channel, d.topic], [true, null, null]);
    const n = one({ direct: 'yes', channel: 7, topic: undefined });
    assert.deepStrictEqual([n.direct, n.channel, n.topic], [false, null, null]);
    assert.strictEqual(one({ message_id: '12' }).message_id, null);
    assert.strictEqual(one({ message_id: 12 }).message_id, 12);
    assert.strictEqual(one({}).display, 'alpha');
    assert.strictEqual(one({}, { display: '' }).display, 'alpha');
    assert.strictEqual(one({}, { display: 'Alpha' }).display, 'Alpha');
    assert.strictEqual(one({}, { paused: 'true' }).paused, false);
    assert.strictEqual(one({}, { paused: true }).paused, true);
    assert.strictEqual(one({}).agent, 'alpha');
});

test('label falls back to name; entries without a usable name are skipped', () => {
    const out = merge([{ name: 'mac', ok: true, status: { generated_at: NOW, agents: [] } }, { name: 'x', label: '', ok: false },
        null, 5, 'server', [], { ok: true }, { name: '', ok: true }, { name: 9, ok: true }], { now: NOW });
    assert.deepStrictEqual(out.machines.map(m => [m.name, m.label]), [['mac', 'mac'], ['x', 'x']]);
});

test('hostile input never throws', () => {
    for (const input of [null, undefined, 5, 'x', {}, [null], [[]], [{ name: 'a', ok: true, status: [] }]]) {
        const out = merge(input, { now: 1 });
        assert.ok(Array.isArray(out.machines) && Array.isArray(out.waits) && Array.isArray(out.unknown));
    }
    assert.doesNotThrow(() => merge([], undefined));
    assert.doesNotThrow(() => merge([ok('mac', bridge([wait()]))], null));
});

test('the input is not changed', () => {
    const input = [ok('mac', fixture('bridge-waiting.json')), down('server')];
    const before = JSON.stringify(input);
    merge(input, { now: NOW });
    assert.strictEqual(JSON.stringify(input), before);
});
