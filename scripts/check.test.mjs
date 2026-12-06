import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ACCESS_PREFIX,
  computeOverallStatus,
  computeUptimePct,
  evaluateResponse,
  updateRollingDays,
} from './check.mjs';

test('evaluateResponse handles public 200 HTML and JSON health', () => {
  const html = evaluateResponse({ httpCode: 200, latencyMs: 120, expectJsonAlive: false });
  assert.equal(html.status, 'operational');
  assert.equal(html.mode, 'public');

  const healthOk = evaluateResponse({
    httpCode: 200,
    body: JSON.stringify({ status: 'alive' }),
    latencyMs: 95,
    expectJsonAlive: true,
  });
  assert.equal(healthOk.status, 'operational');

  const healthBad = evaluateResponse({
    httpCode: 200,
    body: JSON.stringify({ status: 'starting' }),
    latencyMs: 95,
    expectJsonAlive: true,
  });
  assert.equal(healthBad.status, 'degraded');
});

test('evaluateResponse handles pre-launch Cloudflare Access redirect', () => {
  const gated = evaluateResponse({
    httpCode: 302,
    location: `${ACCESS_PREFIX}monigrid.com?kid=abc`,
    latencyMs: 140,
    expectedHost: 'monigrid.com',
  });
  assert.equal(gated.status, 'operational');
  assert.equal(gated.mode, 'access_gate');

  const wrongRedirect = evaluateResponse({
    httpCode: 302,
    location: 'https://example.com/other',
    latencyMs: 140,
    expectedHost: 'monigrid.com',
  });
  assert.equal(wrongRedirect.status, 'down');
});

test('evaluateResponse flags latency > 3000ms as degraded and 5xx/timeout as down', () => {
  assert.equal(evaluateResponse({ httpCode: 200, latencyMs: 3500 }).status, 'degraded');
  assert.equal(evaluateResponse({ httpCode: 502, latencyMs: 250 }).status, 'down');
  assert.equal(evaluateResponse({ httpCode: 0, latencyMs: 10000 }).status, 'down');
});

test('updateRollingDays accumulates counts, averages latency, and caps at 90 days', () => {
  let days = [];
  for (let i = 1; i <= 95; i += 1) {
    const day = `2026-01-${String(i).padStart(3, '0')}`;
    days = updateRollingDays(days, 'operational', 100, day, 90);
  }
  assert.equal(days.length, 90);
  const lastDate = days.at(-1).date;
  days = updateRollingDays(days, 'degraded', 200, lastDate, 90);
  assert.equal(days.at(-1).ok, 1);
  assert.equal(days.at(-1).degraded, 1);
  assert.equal(days.at(-1).checks, 2);
  assert.equal(days.at(-1).avgLatencyMs, 150);
  assert.ok(computeUptimePct(days) < 100 && computeUptimePct(days) > 99);
});

test('computeOverallStatus honors both probes and open GitHub incident labels', () => {
  const allOk = [
    { id: 'web', status: 'operational' },
    { id: 'api', status: 'operational' },
  ];
  assert.equal(computeOverallStatus(allOk, []).state, 'operational');
  assert.equal(
    computeOverallStatus(allOk, [{ state: 'open', labels: ['incident', 'maintenance'] }]).state,
    'maintenance',
  );
  assert.equal(
    computeOverallStatus(allOk, [{ state: 'open', labels: ['incident', 'outage'] }]).state,
    'outage',
  );
  assert.equal(
    computeOverallStatus(
      [
        { id: 'web', status: 'operational' },
        { id: 'api', status: 'down' },
      ],
      [],
    ).state,
    'partial_outage',
  );
});
