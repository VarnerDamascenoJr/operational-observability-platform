import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const signals = ['trace', 'log', 'metric'];
const sampleCount = 5;
const windowMs = 20_000;
const pollMs = 1_000;

export function summarize(samples, signal) {
  if (samples.length === 0 || !signals.includes(signal))
    throw new Error('Invalid measurement summary input');
  const observed = samples.filter((sample) => sample.observedAt[signal] !== null);
  const missing = samples.filter((sample) => sample.observedAt[signal] === null);
  const unknown = missing.filter((sample) => sample.probesOk[signal] === 0).length;
  const delays = observed.map((sample) => Math.round(sample.observedAt[signal] - sample.startedAt));
  return {
    attempted: samples.length,
    observed: observed.length,
    notObserved: missing.length - unknown,
    unknown,
    notObservedFraction: unknown === 0 ? missing.length / samples.length : null,
    observationDelayMs: {
      min: delays.length ? Math.min(...delays) : null,
      max: delays.length ? Math.max(...delays) : null,
      mean: delays.length
        ? Math.round(delays.reduce((sum, value) => sum + value, 0) / delays.length)
        : null,
    },
    queryErrors: samples.reduce((sum, sample) => sum + sample.probeErrors[signal], 0),
  };
}

function requiredEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

async function jsonFetch(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(4_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).pathname}`);
  return response.json();
}

function metricBody(id) {
  const time = (BigInt(Date.now()) * 1_000_000n).toString();
  return {
    resourceMetrics: [
      {
        resource: {
          attributes: [{ key: 'service.name', value: { stringValue: 'telemetry-measurement' } }],
        },
        scopeMetrics: [
          {
            metrics: [
              {
                name: 'telemetry_recovery_probe',
                sum: {
                  aggregationTemporality: 2,
                  isMonotonic: true,
                  dataPoints: [
                    {
                      attributes: [{ key: 'probe_id', value: { stringValue: id } }],
                      startTimeUnixNano: time,
                      timeUnixNano: time,
                      asInt: '1',
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

async function sendBatch(api, otlp, phase) {
  const samples = [];
  for (let i = 0; i < sampleCount; i++) {
    const startedAt = performance.now();
    const metricId = randomBytes(16).toString('hex');
    const response = await fetch(`${api}/demo/transactions?outcome=error&asyncMs=1`, {
      signal: AbortSignal.timeout(5_000),
    });
    const body = await response.json();
    if (
      response.status !== 503 ||
      body.status !== 'failed' ||
      !/^[a-f0-9]{32}$/.test(body.traceId)
    ) {
      throw new Error(`Unexpected demo response in ${phase}`);
    }
    if (samples.some((sample) => sample.traceId === body.traceId))
      throw new Error('Duplicate trace ID');
    let metricAccepted = false;
    try {
      const result = await jsonFetch(`${otlp}/v1/metrics`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(metricBody(metricId)),
      });
      metricAccepted = Number(result.partialSuccess?.rejectedDataPoints ?? 0) === 0;
    } catch {
      // The Collector is intentionally unavailable during the outage phase.
    }
    samples.push({
      phase,
      traceId: body.traceId,
      metricId,
      metricAccepted,
      startedAt,
      observedAt: { trace: null, log: null, metric: null },
      probesOk: { trace: 0, log: 0, metric: 0 },
      probeErrors: { trace: 0, log: 0, metric: 0 },
    });
  }
  return samples;
}

async function probe(sample, signal, urls) {
  if (sample.observedAt[signal] !== null) return;
  try {
    let found;
    if (signal === 'trace') {
      const response = await fetch(`${urls.tempo}/api/traces/${sample.traceId}`, {
        signal: AbortSignal.timeout(4_000),
      });
      if (response.status !== 200 && response.status !== 404)
        throw new Error(`Tempo HTTP ${response.status}`);
      found = response.status === 200;
    } else if (signal === 'log') {
      const params = new URLSearchParams({
        query: `{service_name="collector-outage-test"} | trace_id = "${sample.traceId}"`,
      });
      const result = await jsonFetch(`${urls.loki}/loki/api/v1/query_range?${params}`);
      if (result.status !== 'success' || !Array.isArray(result.data?.result))
        throw new Error('Invalid Loki response');
      found = result.data.result.length > 0;
    } else {
      const params = new URLSearchParams({
        query: `telemetry_recovery_probe_total{probe_id="${sample.metricId}"}`,
      });
      const result = await jsonFetch(`${urls.prometheus}/api/v1/query?${params}`);
      if (result.status !== 'success' || !Array.isArray(result.data?.result))
        throw new Error('Invalid Prometheus response');
      found = result.data.result.length > 0;
    }
    sample.probesOk[signal]++;
    if (found) sample.observedAt[signal] = performance.now();
  } catch {
    sample.probeErrors[signal]++;
  }
}

async function observe(samples, urls, fullWindow) {
  const started = performance.now();
  do {
    await Promise.all(
      samples.flatMap((sample) => signals.map((signal) => probe(sample, signal, urls))),
    );
    if (
      !fullWindow &&
      samples.every((sample) => signals.every((signal) => sample.observedAt[signal] !== null))
    )
      break;
    if (performance.now() - started >= windowMs) break;
    await sleep(pollMs);
  } while (performance.now() - started < windowMs);
  return Math.round(performance.now() - started);
}

async function collectorAction(project, action) {
  await execFileAsync(
    'docker',
    [
      'compose',
      '-p',
      project,
      '-f',
      'tests/integration/collector-outage.compose.yml',
      '-f',
      'tests/integration/telemetry-measurement.compose.yml',
      action,
      'otel-collector',
    ],
    { timeout: 60_000, maxBuffer: 1024 * 1024 },
  );
}

async function waitForCollector(url) {
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      /* Collector is starting. */
    }
    await sleep(1_000);
  }
  throw new Error('Collector did not become ready');
}

export async function main() {
  const api = requiredEnv('MEASUREMENT_API_URL');
  const otlp = requiredEnv('MEASUREMENT_OTLP_URL');
  const health = requiredEnv('MEASUREMENT_HEALTH_URL');
  const project = requiredEnv('MEASUREMENT_PROJECT');
  const output = requiredEnv('MEASUREMENT_OUTPUT');
  const urls = {
    tempo: requiredEnv('MEASUREMENT_TEMPO_URL'),
    loki: requiredEnv('MEASUREMENT_LOKI_URL'),
    prometheus: requiredEnv('MEASUREMENT_PROMETHEUS_URL'),
  };
  await waitForCollector(health);
  const baseline = await sendBatch(api, otlp, 'baseline');
  const baselineObservationMs = await observe(baseline, urls, false);
  await collectorAction(project, 'stop');
  let unavailable = false;
  try {
    await fetch(health, { signal: AbortSignal.timeout(2_000) });
  } catch {
    unavailable = true;
  }
  if (!unavailable) throw new Error('Collector remains reachable after stop');
  const outage = await sendBatch(api, otlp, 'outage');
  const restartAt = performance.now();
  await collectorAction(project, 'start');
  await waitForCollector(health);
  const collectorReadyMs = Math.round(performance.now() - restartAt);
  const recovery = await sendBatch(api, otlp, 'recovery');
  const recoveryObservationMs = await observe([...outage, ...recovery], urls, true);
  const phases = Object.fromEntries(
    [
      ['baseline', baseline],
      ['outage', outage],
      ['recovery', recovery],
    ].map(([name, samples]) => [
      name,
      {
        metricPostsAccepted: samples.filter((sample) => sample.metricAccepted).length,
        signals: Object.fromEntries(signals.map((signal) => [signal, summarize(samples, signal)])),
      },
    ]),
  );
  const firstAfterRestartMs = Object.fromEntries(
    signals.map((signal) => {
      const values = recovery
        .map((sample) => sample.observedAt[signal])
        .filter((value) => value !== null);
      return [signal, values.length ? Math.round(Math.min(...values) - restartAt) : null];
    }),
  );
  const report = {
    generatedAt: new Date().toISOString(),
    scenario: 'isolated Collector stop and restart; error traces bypass probabilistic sampling',
    sampleCountPerPhase: sampleCount,
    requestedObservationWindowMs: windowMs,
    pollIntervalMs: pollMs,
    baselineObservationMs,
    recoveryObservationMs,
    collectorReadyMs,
    firstAfterRestartMs,
    phases,
  };
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  console.error(`Report saved to ${output}`);
  const healthyPhases = [baseline, recovery];
  if (
    healthyPhases.some((samples) =>
      samples.some(
        (sample) =>
          !sample.metricAccepted || signals.some((signal) => sample.observedAt[signal] === null),
      ),
    )
  ) {
    throw new Error('Baseline or recovery telemetry was not fully observed; see report');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
