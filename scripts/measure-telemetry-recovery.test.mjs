import assert from 'node:assert/strict';
import { test } from 'node:test';

import { summarize } from './measure-telemetry-recovery.mjs';

function sample(startedAt, trace, probes = 1, errors = 0) {
  return {
    startedAt,
    observedAt: { trace, log: null, metric: null },
    probesOk: { trace: probes, log: probes, metric: probes },
    probeErrors: { trace: errors, log: errors, metric: errors },
  };
}

test('summarizes first-observation delay and unobserved fraction', () => {
  const result = summarize([sample(100, 200), sample(150, 350), sample(300, null)], 'trace');
  assert.deepEqual(result, {
    attempted: 3,
    observed: 2,
    notObserved: 1,
    unknown: 0,
    notObservedFraction: 1 / 3,
    observationDelayMs: { min: 100, max: 200, mean: 150 },
    queryErrors: 0,
  });
});

test('does not count failed queries as unobserved telemetry', () => {
  const result = summarize([sample(0, null, 0, 2), sample(0, 10)], 'trace');
  assert.equal(result.unknown, 1);
  assert.equal(result.notObserved, 0);
  assert.equal(result.notObservedFraction, null);
  assert.equal(result.queryErrors, 2);
});

test('reports missing delays honestly and rejects invalid inputs', () => {
  const result = summarize([sample(0, null)], 'log');
  assert.equal(result.notObservedFraction, 1);
  assert.deepEqual(result.observationDelayMs, { min: null, max: null, mean: null });
  assert.throws(() => summarize([], 'trace'));
  assert.throws(() => summarize([sample(0, null)], 'unknown'));
});
