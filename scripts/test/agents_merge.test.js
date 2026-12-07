'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { merge } = require('../agents_merge.js');

const NOW = 1796608800;

/* ------------------------------------------------------------- fixtures */

function mkWait(fields) {
  return Object.assign(
    {
      kind: 'question',
      question: 'question?',
      channel: null,
      topic: null,
      direct: false,
      message_id: 0,
      since: NOW - 60,
    },
    fields || {}
  );
}

function mkAgent(name, waits, extra) {
  return Object.assign(
    {
      name: name,
      display: name,
      paused: false,
      running: 0,
      queued: 0,
      waits: waits || [],
    },
    extra || {}
  );
}

function mkStatus(agents, generatedAt) {
  return {
    generated_at: generatedAt === undefined ? NOW : generatedAt,
    agents: agents || [],
  };
}

function mkResult(name, status, extra) {
  return Object.assign(
    { name: name, label: name, ok: true, error: null, status: status },
    extra || {}
  );
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    Object.keys(value).forEach(function (key) {
      deepFreeze(value[key]);
    });
  }
  return value;
}

function manyWaitFixture() {
  return [
    mkResult('hub', mkStatus([
      mkAgent('a1', [
        mkWait({ message_id: 1, kind: 'question', since: 100, question: 'q1' }),
        mkWait({ message_id: 2, kind: 'declared', since: 300, question: 'q2' }),
        mkWait({ message_id: 3, kind: 'question', since: 200, question: 'q3' }),
        mkWait({ message_id: 11, kind: 'question', since: 450, question: 'q11' }),
        mkWait({ message_id: 12, kind: 'declared', since: 200, question: 'q12' }),
      ], { running: 1, queued: 1 }),
      mkAgent('a2', [
        mkWait({ message_id: 4, kind: 'declared', since: 50, question: 'q4' }),
        mkWait({ message_id: 5, kind: 'question', since: 400, question: 'q5' }),
        mkWait({ message_id: 6, kind: 'question', since: 150, question: 'q6' }),
      ], { running: 2 }),
      mkAgent('a3', [
        mkWait({ message_id: 7, kind: 'question', since: 250, question: 'q7' }),
        mkWait({ message_id: 8, kind: 'declared', since: 350, question: 'q8' }),
        mkWait({ message_id: 9, kind: 'question', since: 100, question: 'q9' }),
        mkWait({ message_id: 10, kind: 'question', since: 500, question: 'q10' }),
      ], { queued: 3 }),
    ])),
  ];
}

/* ---------------------------------------------------------------- tests */

test('merges two ok bridges, waits ordered declared-first then oldest', function () {
  const results = [
    mkResult('server', mkStatus([
      mkAgent('alpha', [
        mkWait({
          kind: 'declared',
          question: 'Run the migration now or after the backup?',
          channel: 'ops',
          topic: 'database',
          direct: false,
          message_id: 1234,
          since: NOW - 3600,
        }),
        mkWait({
          kind: 'question',
          question: 'Which layout do you want?',
          channel: 'ignored',
          topic: 'ignored',
          direct: true,
          message_id: 1240,
          since: NOW - 1800,
        }),
      ], { display: 'Alpha', running: 1 }),
      mkAgent('beta', [], { paused: true }),
    ]), { label: 'Server' }),
    mkResult('workstation', mkStatus([
      mkAgent('gamma', [
        mkWait({ question: 'Deploy?', message_id: 7, since: NOW - 600 }),
      ], { queued: 2 }),
    ])),
  ];

  const out = merge(results, { now: NOW, maxAge: 90 });

  assert.strictEqual(out.generated_at, NOW);
  assert.deepStrictEqual(out.unknown, []);
  assert.strictEqual(out.machines.length, 2);

  assert.deepStrictEqual(out.machines[0], {
    name: 'server',
    label: 'Server',
    state: 'ok',
    reason: null,
    agents: 2,
    waiting: 2,
    running: 1,
    queued: 0,
  });
  assert.deepStrictEqual(out.machines[1], {
    name: 'workstation',
    label: 'workstation',
    state: 'ok',
    reason: null,
    agents: 1,
    waiting: 1,
    running: 0,
    queued: 2,
  });

  assert.deepStrictEqual(out.waits.map(function (w) { return w.message_id; }), [1234, 1240, 7]);

  assert.deepStrictEqual(out.waits[0], {
    machine: 'server',
    machineLabel: 'Server',
    agent: 'alpha',
    display: 'Alpha',
    paused: false,
    kind: 'declared',
    question: 'Run the migration now or after the backup?',
    channel: 'ops',
    topic: 'database',
    direct: false,
    message_id: 1234,
    since: NOW - 3600,
  });
  assert.deepStrictEqual(out.waits[1], {
    machine: 'server',
    machineLabel: 'Server',
    agent: 'alpha',
    display: 'Alpha',
    paused: false,
    kind: 'question',
    question: 'Which layout do you want?',
    channel: null,
    topic: null,
    direct: true,
    message_id: 1240,
    since: NOW - 1800,
  });
  assert.deepStrictEqual(out.waits[2], {
    machine: 'workstation',
    machineLabel: 'workstation',
    agent: 'gamma',
    display: 'gamma',
    paused: false,
    kind: 'question',
    question: 'Deploy?',
    channel: null,
    topic: null,
    direct: false,
    message_id: 7,
    since: NOW - 600,
  });
});

test('an unreachable bridge is unknown and contributes no waits', function () {
  const results = [
    { name: 'server', label: 'Server', ok: false, error: 'timeout', status: null },
    mkResult('workstation', mkStatus([
      mkAgent('gamma', [mkWait({ message_id: 7, question: 'Deploy?' })]),
    ])),
  ];

  const out = merge(results, { now: NOW });

  assert.deepStrictEqual(out.unknown, ['server']);
  assert.deepStrictEqual(out.machines[0], {
    name: 'server',
    label: 'Server',
    state: 'unknown',
    reason: 'unreachable',
    agents: null,
    waiting: null,
    running: null,
    queued: null,
  });
  assert.strictEqual(out.machines[1].state, 'ok');
  assert.deepStrictEqual(out.waits.map(function (w) { return w.message_id; }), [7]);

  // ok must be exactly true
  const notTrue = merge(
    [{ name: 'server', ok: 'true', error: null, status: mkStatus([mkAgent('a', [mkWait({ message_id: 1 })])]) }],
    { now: NOW }
  );
  assert.strictEqual(notTrue.machines[0].reason, 'unreachable');
  assert.deepStrictEqual(notTrue.waits, []);
});

test('stale and far-future answers are unknown; exactly maxAge is still ok', function () {
  function at(gen) {
    return mkResult('server', mkStatus([mkAgent('alpha', [mkWait({ message_id: 1 })])], gen));
  }

  const old = merge([at(NOW - 91)], { now: NOW, maxAge: 90 });
  assert.strictEqual(old.machines[0].state, 'unknown');
  assert.strictEqual(old.machines[0].reason, 'stale');
  assert.deepStrictEqual(old.unknown, ['server']);
  assert.deepStrictEqual(old.waits, []);
  assert.deepStrictEqual(
    [old.machines[0].agents, old.machines[0].waiting, old.machines[0].running, old.machines[0].queued],
    [null, null, null, null]
  );

  const future = merge([at(NOW + 91)], { now: NOW, maxAge: 90 });
  assert.strictEqual(future.machines[0].reason, 'stale');
  assert.deepStrictEqual(future.unknown, ['server']);

  const edgePast = merge([at(NOW - 90)], { now: NOW, maxAge: 90 });
  assert.strictEqual(edgePast.machines[0].state, 'ok');
  assert.strictEqual(edgePast.machines[0].reason, null);

  const edgeFuture = merge([at(NOW + 90)], { now: NOW, maxAge: 90 });
  assert.strictEqual(edgeFuture.machines[0].state, 'ok');

  // default maxAge is 90
  assert.strictEqual(merge([at(NOW - 91)], { now: NOW }).machines[0].reason, 'stale');
  assert.strictEqual(merge([at(NOW - 90)], { now: NOW }).machines[0].state, 'ok');
});

test('nobody waiting on any bridge', function () {
  const results = [
    mkResult('server', mkStatus([mkAgent('alpha', [], { running: 2, queued: 1 })])),
    mkResult('workstation', mkStatus([])),
  ];

  const out = merge(results, { now: NOW });

  assert.deepStrictEqual(out.waits, []);
  assert.deepStrictEqual(out.unknown, []);
  assert.deepStrictEqual(out.machines.map(function (m) { return m.state; }), ['ok', 'ok']);
  assert.deepStrictEqual(out.machines[0], {
    name: 'server', label: 'server', state: 'ok', reason: null,
    agents: 1, waiting: 0, running: 2, queued: 1,
  });
  assert.deepStrictEqual(out.machines[1], {
    name: 'workstation', label: 'workstation', state: 'ok', reason: null,
    agents: 0, waiting: 0, running: 0, queued: 0,
  });
});

test('every bridge unknown: no waits, unknown lists them all', function () {
  const results = [
    { name: 'a', label: 'A', ok: false, error: 'timeout', status: null },
    { name: 'b', label: 'B', ok: true, error: null, status: { generated_at: 'nope', agents: [] } },
    { name: 'c', label: 'C', ok: true, error: null, status: mkStatus([], NOW - 5000) },
  ];

  const out = merge(results, { now: NOW });

  assert.deepStrictEqual(out.waits, []);
  assert.deepStrictEqual(out.unknown, ['a', 'b', 'c']);
  assert.deepStrictEqual(out.machines.map(function (m) { return m.reason; }),
    ['unreachable', 'malformed', 'stale']);
  assert.deepStrictEqual(out.machines.map(function (m) { return m.state; }),
    ['unknown', 'unknown', 'unknown']);
});

test('unknown keeps config order, interleaved with ok machines', function () {
  const results = [
    { name: 'first', ok: false, error: 'timeout', status: null },
    mkResult('second', mkStatus([mkAgent('a', [mkWait({ message_id: 1 })])])),
    { name: 'third', ok: true, error: null, status: { generated_at: NOW, agents: 'nope' } },
    { name: 'fourth', ok: false, error: 'dns', status: null },
  ];

  const out = merge(results, { now: NOW });

  assert.deepStrictEqual(out.unknown, ['first', 'third', 'fourth']);
  assert.deepStrictEqual(out.machines.map(function (m) { return m.state; }),
    ['unknown', 'ok', 'unknown', 'unknown']);
  assert.deepStrictEqual(out.waits.map(function (w) { return w.message_id; }), [1]);
});

test('12 waits across 3 agents: none dropped, order correct', function () {
  const out = merge(manyWaitFixture(), { now: NOW });

  assert.strictEqual(out.waits.length, 12);
  assert.deepStrictEqual(out.unknown, []);
  assert.deepStrictEqual(out.machines[0], {
    name: 'hub', label: 'hub', state: 'ok', reason: null,
    agents: 3, waiting: 12, running: 3, queued: 4,
  });
  assert.deepStrictEqual(
    out.waits.map(function (w) { return w.message_id; }),
    [4, 12, 2, 8, 1, 9, 6, 3, 7, 5, 11, 10]
  );
  assert.deepStrictEqual(
    out.waits.map(function (w) { return w.kind; }),
    ['declared', 'declared', 'declared', 'declared',
     'question', 'question', 'question', 'question',
     'question', 'question', 'question', 'question']
  );
});

test('ties keep input order across machines, agents and waits', function () {
  const results = [
    mkResult('one', mkStatus([
      mkAgent('a', [mkWait({ message_id: 1, since: 10 }), mkWait({ message_id: 2, since: 10 })]),
    ])),
    mkResult('two', mkStatus([
      mkAgent('b', [mkWait({ message_id: 3, since: 10 })]),
    ])),
  ];

  const out = merge(results, { now: NOW });
  assert.deepStrictEqual(out.waits.map(function (w) { return w.message_id; }), [1, 2, 3]);
});

test('each malformed case is unknown/malformed', function () {
  const cases = [
    ['status is null', null],
    ['status is an array', []],
    ['generated_at missing', { agents: [] }],
    ['generated_at is a string', { generated_at: '1796608800', agents: [] }],
    ['generated_at is NaN', { generated_at: NaN, agents: [] }],
    ['generated_at is Infinity', { generated_at: Infinity, agents: [] }],
    ['agents missing', { generated_at: NOW }],
    ['agents is not an array', { generated_at: NOW, agents: {} }],
    ['agent is not an object', { generated_at: NOW, agents: ['alpha'] }],
    ['agent name missing', { generated_at: NOW, agents: [{ waits: [] }] }],
    ['agent name empty', { generated_at: NOW, agents: [{ name: '', waits: [] }] }],
    ['agent waits missing', { generated_at: NOW, agents: [{ name: 'alpha' }] }],
    ['wait is not an object', { generated_at: NOW, agents: [{ name: 'alpha', waits: [null] }] }],
    ['wait since missing', { generated_at: NOW, agents: [{ name: 'alpha', waits: [{ question: 'q' }] }] }],
    ['wait since not a number', { generated_at: NOW, agents: [{ name: 'alpha', waits: [{ question: 'q', since: 'x' }] }] }],
    ['wait since is NaN', { generated_at: NOW, agents: [{ name: 'alpha', waits: [{ question: 'q', since: NaN }] }] }],
    ['wait question missing', { generated_at: NOW, agents: [{ name: 'alpha', waits: [{ since: 1 }] }] }],
    ['wait question not a string', { generated_at: NOW, agents: [{ name: 'alpha', waits: [{ since: 1, question: 5 }] }] }],
  ];

  for (const [label, status] of cases) {
    const out = merge([mkResult('server', status)], { now: NOW });
    assert.strictEqual(out.machines[0].state, 'unknown', label);
    assert.strictEqual(out.machines[0].reason, 'malformed', label);
    assert.deepStrictEqual(out.unknown, ['server'], label);
    assert.deepStrictEqual(out.waits, [], label);
    assert.deepStrictEqual(
      [out.machines[0].agents, out.machines[0].waiting, out.machines[0].running, out.machines[0].queued],
      [null, null, null, null],
      label
    );
  }

  // status key absent entirely
  const missing = merge([{ name: 'server', ok: true, error: null }], { now: NOW });
  assert.strictEqual(missing.machines[0].reason, 'malformed');
});

test('a malformed bridge contributes none of its well-formed waits', function () {
  const broken = mkResult('server', mkStatus([
    mkAgent('alpha', [mkWait({ message_id: 1, question: 'good one' })]),
    mkAgent('beta', [mkWait({ message_id: 2, question: 'also good', since: 'nope' })]),
  ]));
  const good = mkResult('workstation', mkStatus([
    mkAgent('gamma', [mkWait({ message_id: 3, question: 'fine' })]),
  ]));

  const out = merge([broken, good], { now: NOW });

  assert.deepStrictEqual(out.waits.map(function (w) { return w.message_id; }), [3]);
  assert.deepStrictEqual(out.unknown, ['server']);
  assert.strictEqual(out.machines[0].waiting, null);
  assert.strictEqual(out.machines[1].waiting, 1);
});

test('question text is cleaned, clipped and never interpreted', function () {
  const cases = [
    ['line1\n\tline2\u0000\u001F\u007Fend', 'line1 line2 end'],
    ['a\u0000b', 'a b'],
    ['a     \n\n  b', 'a b'],
    ['  padded  ', 'padded'],
    ['', '(no question text)'],
    ['   \n\t  ', '(no question text)'],
    ['x'.repeat(500), 'x'.repeat(140)],
    ['<b>x</b>', '<b>x</b>'],
    ['&amp;&lt;script&gt;', '&amp;&lt;script&gt;'],
  ];

  for (const [input, expected] of cases) {
    const out = merge(
      [mkResult('server', mkStatus([mkAgent('alpha', [mkWait({ question: input, message_id: 1 })])]))],
      { now: NOW }
    );
    assert.strictEqual(out.waits[0].question, expected, JSON.stringify(input));
    assert.ok(out.waits[0].question.length <= 140, JSON.stringify(input));
  }
});

test('kind is declared only for the exact string; direct forces null channel and topic', function () {
  const waits = [
    { kind: 'declared', question: 'd1', channel: 'ops', topic: 'db', direct: false, message_id: 1, since: 10 },
    { kind: 'Declared', question: 'd2', channel: 'ops', topic: 'db', direct: false, message_id: 2, since: 10 },
    { kind: 'DECLARED', question: 'd3', channel: 'ops', topic: 'db', direct: false, message_id: 3, since: 10 },
    { kind: null, question: 'd4', channel: 'ops', topic: 'db', direct: false, message_id: 4, since: 10 },
    { kind: 'question', question: 'd5', channel: 'ops', topic: 'db', direct: true, message_id: 5, since: 10 },
    { kind: 'question', question: 'd6', channel: 'ops', topic: 'db', direct: 'yes', message_id: 6, since: 10 },
    { kind: 'question', question: 'd7', channel: 42, topic: {}, direct: false, message_id: 7, since: 10 },
    { kind: 'question', question: 'd8', channel: null, topic: null, direct: false, message_id: 'x', since: 10 },
    { kind: 'question', question: 'd9', channel: null, topic: null, direct: false, message_id: NaN, since: 10 },
  ];

  const out = merge([mkResult('server', mkStatus([mkAgent('alpha', waits)]))], { now: NOW });

  assert.deepStrictEqual(out.waits.map(function (w) { return w.kind; }),
    ['declared', 'question', 'question', 'question', 'question',
     'question', 'question', 'question', 'question']);
  assert.deepStrictEqual(out.waits.map(function (w) { return w.message_id; }), [1, 2, 3, 4, 5, 6, 7, null, null]);

  assert.strictEqual(out.waits[4].direct, true);
  assert.strictEqual(out.waits[4].channel, null);
  assert.strictEqual(out.waits[4].topic, null);

  assert.strictEqual(out.waits[5].direct, false);
  assert.strictEqual(out.waits[5].channel, 'ops');
  assert.strictEqual(out.waits[5].topic, 'db');

  assert.strictEqual(out.waits[6].channel, null);
  assert.strictEqual(out.waits[6].topic, null);

  assert.strictEqual(out.waits[7].message_id, null);
  assert.strictEqual(out.waits[8].message_id, null);
});

test('display falls back to the agent name and paused is strictly true', function () {
  const agents = [
    { name: 'alpha', display: 'Alpha', paused: true, running: 0, queued: 0, waits: [] },
    { name: 'beta', display: '', paused: 'yes', running: 0, queued: 0, waits: [] },
    { name: 'gamma', paused: false, running: 0, queued: 0,
      waits: [{ kind: 'question', question: 'q', since: 5 }] },
  ];

  const out = merge([mkResult('server', mkStatus(agents))], { now: NOW });

  assert.strictEqual(out.waits.length, 1);
  assert.strictEqual(out.waits[0].agent, 'gamma');
  assert.strictEqual(out.waits[0].display, 'gamma');
  assert.strictEqual(out.waits[0].paused, false);
  assert.strictEqual(out.machines[0].agents, 3);
  assert.strictEqual(out.machines[0].waiting, 1);
});

test('entries without a usable name are skipped entirely', function () {
  const results = [
    null,
    42,
    'server',
    {},
    { name: '' },
    { name: 7 },
    { name: '   ' },
    mkResult('server', mkStatus([mkAgent('alpha', [mkWait({ message_id: 1 })])])),
  ];

  const out = merge(results, { now: NOW });

  assert.deepStrictEqual(out.machines.map(function (m) { return m.name; }), ['server']);
  assert.deepStrictEqual(out.unknown, []);
  assert.deepStrictEqual(out.waits.map(function (w) { return w.message_id; }), [1]);
});

test('label falls back to name when missing or empty', function () {
  const results = [
    mkResult('one', mkStatus([]), { label: 'One' }),
    mkResult('two', mkStatus([]), { label: '' }),
    mkResult('three', mkStatus([]), { label: null }),
  ];

  const out = merge(results, { now: NOW });

  assert.deepStrictEqual(out.machines.map(function (m) { return m.label; }), ['One', 'two', 'three']);
  assert.deepStrictEqual(out.waits, []);
});

test('hostile input never throws', function () {
  const hostile = [
    [null, { now: 1 }],
    [undefined, undefined],
    ['server', { now: 1 }],
    [42, { now: 1 }],
    [[null, 1, 'x', {}, { name: '' }, { name: 7 }], { now: 1 }],
    [[{ name: 'server', ok: true, status: [] }], { now: 1 }],
    [[{ name: 'server', ok: true, status: { generated_at: NOW, agents: [null] } }], { now: 1 }],
    [[{ name: 'server', ok: true, status: { generated_at: NOW, agents: [{ name: 'a', waits: [{}] }] } }], { now: 1 }],
    [[{ name: 'server', ok: true, status: { generated_at: NOW, agents: [{ name: 'a', waits: [[]] }] } }], { now: 1 }],
    [[{ name: 'server', ok: true, status: { generated_at: NOW, agents: [{ name: 'a', waits: 'x' }] } }], { now: 1 }],
    [[{ name: 'server', ok: true, status: mkStatus([mkAgent('a', [mkWait({ message_id: 1 })])]) }], null],
    [[{ name: 'server', ok: true, status: mkStatus([mkAgent('a', [mkWait({ message_id: 1 })])]) }], 'nope'],
    [[{ name: 'server', ok: true, status: mkStatus([mkAgent('a', [mkWait({ message_id: 1 })])]) }], { now: 'x', maxAge: 'y' }],
  ];

  for (const [results, opts] of hostile) {
    let out = null;
    assert.doesNotThrow(function () { out = merge(results, opts); });
    assert.ok(out && typeof out === 'object');
    assert.ok(Array.isArray(out.machines));
    assert.ok(Array.isArray(out.waits));
    assert.ok(Array.isArray(out.unknown));
  }

  assert.deepStrictEqual(merge(null, { now: 1 }), {
    generated_at: 1, machines: [], waits: [], unknown: [],
  });
});

test('input objects are not mutated', function () {
  const results = manyWaitFixture();
  const before = JSON.parse(JSON.stringify(results));

  const out = merge(results, { now: NOW });

  assert.deepStrictEqual(results, before);
  assert.strictEqual(out.waits.length, 12);
});

test('frozen input is accepted and not mutated', function () {
  const results = deepFreeze(manyWaitFixture());

  let out = null;
  assert.doesNotThrow(function () { out = merge(results, { now: NOW }); });
  assert.strictEqual(out.waits.length, 12);
  assert.strictEqual(out.machines[0].state, 'ok');
  assert.strictEqual(out.machines[0].waiting, 12);
});
