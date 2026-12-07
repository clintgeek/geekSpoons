'use strict';

/**
 * agents_merge.js
 *
 * Merge the status answers of several bridges into one desk-display payload.
 *
 * The rule that matters most: blind is not green. A bridge we could not read,
 * whose answer is old, or whose answer is malformed, comes out as 'unknown'
 * with null counters and none of its waits -- never as "nobody waiting".
 *
 * Pure function: no I/O, no clocks, no globals, no dependencies, never throws.
 */

const DEFAULT_MAX_AGE = 90;
const MAX_QUESTION_CHARS = 140;
const NO_QUESTION = '(no question text)';

const KIND_DECLARED = 'declared';
const KIND_QUESTION = 'question';

const STATE_OK = 'ok';
const STATE_UNKNOWN = 'unknown';

const REASON_UNREACHABLE = 'unreachable';
const REASON_MALFORMED = 'malformed';
const REASON_STALE = 'stale';

/* ---------------------------------------------------------------- helpers */

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Collapse every run of whitespace / control characters into a single space,
 * trim, clip to 140 characters. Plain text: nothing is escaped or interpreted.
 */
function cleanQuestion(raw) {
  if (typeof raw !== 'string') return NO_QUESTION;
  const collapsed = raw.replace(/[\s\u0000-\u001F\u007F]+/g, ' ').trim();
  if (collapsed === '') return NO_QUESTION;
  const chars = Array.from(collapsed);
  if (chars.length <= MAX_QUESTION_CHARS) return collapsed;
  return chars.slice(0, MAX_QUESTION_CHARS).join('');
}

/* -------------------------------------------------------------- validation */

/** Strict: anything that is not exactly this shape is malformed. No repair. */
function isValidStatus(status) {
  if (!isObject(status)) return false;
  if (!isFiniteNumber(status.generated_at)) return false;
  if (!Array.isArray(status.agents)) return false;

  for (let i = 0; i < status.agents.length; i += 1) {
    const agent = status.agents[i];
    if (!isObject(agent)) return false;
    if (!isNonEmptyString(agent.name)) return false;
    if (!Array.isArray(agent.waits)) return false;

    for (let j = 0; j < agent.waits.length; j += 1) {
      const wait = agent.waits[j];
      if (!isObject(wait)) return false;
      if (!isFiniteNumber(wait.since)) return false;
      if (typeof wait.question !== 'string') return false;
    }
  }
  return true;
}

/* ------------------------------------------------------------- wait output */

function buildWait(machineName, machineLabel, agent, wait) {
  const direct = wait.direct === true;
  return {
    machine: machineName,
    machineLabel: machineLabel,
    agent: agent.name,
    display: isNonEmptyString(agent.display) ? agent.display : agent.name,
    paused: agent.paused === true,
    kind: wait.kind === KIND_DECLARED ? KIND_DECLARED : KIND_QUESTION,
    question: cleanQuestion(wait.question),
    channel: direct ? null : (typeof wait.channel === 'string' ? wait.channel : null),
    topic: direct ? null : (typeof wait.topic === 'string' ? wait.topic : null),
    direct: direct,
    message_id: isFiniteNumber(wait.message_id) ? wait.message_id : null,
    since: wait.since,
  };
}

/** declared before question; within a kind oldest first; ties keep input order. */
function compareCollected(a, b) {
  const ka = a.wait.kind;
  const kb = b.wait.kind;
  if (ka !== kb) return ka === KIND_DECLARED ? -1 : 1;
  if (a.wait.since !== b.wait.since) return a.wait.since - b.wait.since;
  return a.order - b.order;
}

/* -------------------------------------------------------------------- merge */

function buildMerge(results, now, maxAge) {
  const list = Array.isArray(results) ? results : [];
  const machines = [];
  const unknown = [];
  const collected = [];
  let order = 0;

  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i];
    if (!isObject(entry)) continue;

    let name;
    try {
      name = entry.name;
    } catch (err) {
      continue; // unreadable entry: skipped entirely
    }
    if (!isNonEmptyString(name)) continue;

    let label = name;
    let state = STATE_UNKNOWN;
    let reason = REASON_UNREACHABLE;
    let agents = null;
    let waiting = null;
    let running = null;
    let queued = null;
    const machineWaits = [];

    try {
      if (isNonEmptyString(entry.label)) label = entry.label;

      if (entry.ok !== true) {
        reason = REASON_UNREACHABLE;
      } else {
        const status = entry.status;
        if (!isValidStatus(status)) {
          reason = REASON_MALFORMED;
        } else if (now === null || Math.abs(now - status.generated_at) > maxAge) {
          // A clock far in the future is as untrustworthy as one in the past.
          // (now === null: no usable clock, so nothing can be trusted.)
          reason = REASON_STALE;
        } else {
          state = STATE_OK;
          reason = null;

          const agentList = status.agents;
          agents = agentList.length;
          waiting = 0;
          running = 0;
          queued = 0;

          for (let a = 0; a < agentList.length; a += 1) {
            const agent = agentList[a];
            if (isFiniteNumber(agent.running)) running += agent.running;
            if (isFiniteNumber(agent.queued)) queued += agent.queued;

            const waitList = agent.waits;
            for (let w = 0; w < waitList.length; w += 1) {
              waiting += 1;
              machineWaits.push({
                order: order,
                wait: buildWait(name, label, agent, waitList[w]),
              });
              order += 1;
            }
          }
        }
      }
    } catch (err) {
      // Hostile input (throwing getters, proxies): never green, never throw.
      state = STATE_UNKNOWN;
      reason = REASON_MALFORMED;
      agents = null;
      waiting = null;
      running = null;
      queued = null;
      machineWaits.length = 0;
    }

    machines.push({
      name: name,
      label: label,
      state: state,
      reason: reason,
      agents: agents,
      waiting: waiting,
      running: running,
      queued: queued,
    });
    if (state === STATE_UNKNOWN) unknown.push(name);
    for (let k = 0; k < machineWaits.length; k += 1) collected.push(machineWaits[k]);
  }

  collected.sort(compareCollected);
  const waits = collected.map(function (item) {
    return item.wait;
  });

  return { generated_at: now, machines: machines, waits: waits, unknown: unknown };
}

function merge(results, opts) {
  let now = null;
  let maxAge = DEFAULT_MAX_AGE;

  try {
    if (isObject(opts)) {
      if (isFiniteNumber(opts.now)) now = opts.now;
      if (isFiniteNumber(opts.maxAge)) maxAge = opts.maxAge;
    }
  } catch (err) {
    // keep defaults
  }

  try {
    return buildMerge(results, now, maxAge);
  } catch (err) {
    return { generated_at: now, machines: [], waits: [], unknown: [] };
  }
}

module.exports = { merge };
