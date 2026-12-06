#!/usr/bin/env node
/**
 * Independent MoniGrid external availability probe & GitHub Issues incident sync.
 * Zero external dependencies — runs on Node 22+ in GitHub Actions or locally.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DOCS_DIR = resolve(__dirname, '../docs');
const STATUS_PATH = resolve(DOCS_DIR, 'status.json');
const INCIDENTS_PATH = resolve(DOCS_DIR, 'incidents.json');

export const ACCESS_PREFIX = 'https://miver.cloudflareaccess.com/cdn-cgi/access/login/';
export const DEGRADED_LATENCY_MS = 3000;
export const REQUEST_TIMEOUT_MS = 10000;
export const MAX_DAYS = 90;

export const TARGETS = [
  {
    id: 'web',
    name: 'Web Application & Website',
    description: 'Public landing pages, customer workspace, and authentication entrypoints.',
    url: 'https://monigrid.com/',
    expectedHost: 'monigrid.com',
    expectJsonAlive: false,
  },
  {
    id: 'api',
    name: 'Monitoring API & Health',
    description: 'REST API, monitor configuration endpoints, and backend readiness.',
    url: 'https://monigrid.com/health/',
    expectedHost: 'monigrid.com',
    expectJsonAlive: true,
  },
  {
    id: 'docs',
    name: 'Documentation & Developer Portal',
    description: 'Quickstart guides, API reference, MCP docs, and webhook schemas.',
    url: 'https://monigrid.com/docs/',
    expectedHost: 'monigrid.com',
    expectJsonAlive: false,
  },
];

export function evaluateResponse({ httpCode, location = '', body = '', latencyMs = 0, expectedHost = 'monigrid.com', expectJsonAlive = false }) {
  if (httpCode === 200) {
    if (expectJsonAlive) {
      try {
        const parsed = JSON.parse(body);
        if (parsed?.status !== 'alive') {
          return { status: 'degraded', mode: 'public', note: 'Health payload missing alive status' };
        }
      } catch {
        return { status: 'degraded', mode: 'public', note: 'Health endpoint returned non-JSON body' };
      }
    }
    if (latencyMs > DEGRADED_LATENCY_MS) {
      return { status: 'degraded', mode: 'public', note: `Elevated response time (${latencyMs} ms)` };
    }
    return { status: 'operational', mode: 'public', note: 'Responding normally' };
  }

  if (
    httpCode === 302 &&
    typeof location === 'string' &&
    location.startsWith(`${ACCESS_PREFIX}${expectedHost}`)
  ) {
    if (latencyMs > DEGRADED_LATENCY_MS) {
      return { status: 'degraded', mode: 'access_gate', note: `Elevated edge response (${latencyMs} ms)` };
    }
    return { status: 'operational', mode: 'access_gate', note: 'Edge & access gate reachable (pre-launch)' };
  }

  if (httpCode === 0) {
    return { status: 'down', mode: 'error', note: 'Connection failed or timed out' };
  }

  return { status: 'down', mode: 'error', note: `Unexpected HTTP ${httpCode}` };
}

export async function probeTarget(target, fetchImpl = fetch) {
  const started = performance.now();
  const checkedAt = new Date().toISOString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let httpCode = 0;
  let location = '';
  let body = '';

  try {
    const res = await fetchImpl(target.url, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'User-Agent': 'MoniGrid-Status-Probe/1.0 (+https://status.monigrid.com)',
        Accept: target.expectJsonAlive ? 'application/json' : 'text/html,*/*',
        'Cache-Control': 'no-cache',
      },
    });
    httpCode = res.status;
    location = res.headers.get('location') || '';
    if (httpCode === 200 && target.expectJsonAlive) {
      body = (await res.text()).slice(0, 4096);
    } else {
      await res.body?.cancel?.();
    }
  } catch {
    httpCode = 0;
  } finally {
    clearTimeout(timer);
  }

  const latencyMs = Math.max(1, Math.round(performance.now() - started));
  const verdict = evaluateResponse({
    httpCode,
    location,
    body,
    latencyMs,
    expectedHost: target.expectedHost,
    expectJsonAlive: target.expectJsonAlive,
  });

  return {
    id: target.id,
    name: target.name,
    description: target.description,
    url: target.url,
    status: verdict.status,
    mode: verdict.mode,
    note: verdict.note,
    httpCode,
    latencyMs,
    checkedAt,
  };
}

export function updateRollingDays(existingDays, status, latencyMs, dateStr, maxDays = MAX_DAYS) {
  const days = Array.isArray(existingDays) ? existingDays.map((d) => ({ ...d })) : [];
  let entry = days.find((d) => d.date === dateStr);
  if (!entry) {
    entry = { date: dateStr, ok: 0, degraded: 0, down: 0, checks: 0, avgLatencyMs: 0 };
    days.push(entry);
  }
  const prevChecks = Number(entry.checks) || (Number(entry.ok) + Number(entry.degraded) + Number(entry.down));
  const prevAvg = Number(entry.avgLatencyMs) || 0;

  if (status === 'operational') entry.ok = (Number(entry.ok) || 0) + 1;
  else if (status === 'degraded') entry.degraded = (Number(entry.degraded) || 0) + 1;
  else entry.down = (Number(entry.down) || 0) + 1;

  entry.checks = prevChecks + 1;
  entry.avgLatencyMs = Math.round(((prevAvg * prevChecks) + latencyMs) / entry.checks);

  days.sort((a, b) => a.date.localeCompare(b.date));
  return days.slice(-maxDays);
}

export function computeUptimePct(days) {
  let total = 0;
  let healthy = 0;
  for (const d of days || []) {
    const ok = Number(d.ok) || 0;
    const deg = Number(d.degraded) || 0;
    const down = Number(d.down) || 0;
    total += ok + deg + down;
    healthy += ok + deg * 0.5;
  }
  if (total === 0) return null;
  return Number(((healthy / total) * 100).toFixed(2));
}

export function computeOverallStatus(services, activeIncidents) {
  const incidentLabels = new Set(
    (activeIncidents || []).flatMap((inc) => (inc.labels || []).map((l) => l.toLowerCase())),
  );
  const downCount = services.filter((s) => s.status === 'down').length;
  const degradedCount = services.filter((s) => s.status === 'degraded').length;

  if (incidentLabels.has('outage') || (downCount > 0 && downCount === services.length)) {
    return {
      state: 'outage',
      label: 'Major Service Outage',
      detail: 'One or more critical MoniGrid services are currently unreachable.',
    };
  }
  if (downCount > 0) {
    return {
      state: 'partial_outage',
      label: 'Partial Service Disruption',
      detail: 'Some MoniGrid components are experiencing availability issues.',
    };
  }
  if (incidentLabels.has('degraded') || degradedCount > 0) {
    return {
      state: 'degraded',
      label: 'Degraded Performance',
      detail: 'Services are reachable with elevated latency or partial degradation.',
    };
  }
  if (incidentLabels.has('maintenance')) {
    return {
      state: 'maintenance',
      label: 'Scheduled Maintenance',
      detail: 'Planned maintenance is currently underway.',
    };
  }
  return {
    state: 'operational',
    label: 'All Systems Operational',
    detail: 'All monitored MoniGrid endpoints are responding normally.',
  };
}

async function fetchIncidents(repo, token, fetchImpl = fetch) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'MoniGrid-Status-Probe/1.0',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const url = `https://api.github.com/repos/${repo}/issues?labels=incident&state=all&sort=updated&direction=desc&per_page=15`;
  const res = await fetchImpl(url, { headers });
  if (!res.ok) {
    throw new Error(`GitHub Issues API returned ${res.status}`);
  }
  const raw = await res.json();
  return (Array.isArray(raw) ? raw : [])
    .filter((issue) => !issue.pull_request)
    .map((issue) => ({
      number: issue.number,
      title: issue.title,
      state: issue.state,
      labels: (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean),
      body: typeof issue.body === 'string' ? issue.body.slice(0, 2000) : '',
      createdAt: issue.created_at,
      updatedAt: issue.updated_at,
      closedAt: issue.closed_at,
      comments: issue.comments || 0,
      url: issue.html_url,
    }));
}

async function readJsonSafe(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return fallback;
  }
}

export async function run() {
  const now = new Date();
  const todayUtc = now.toISOString().slice(0, 10);
  const repo = process.env.GITHUB_REPOSITORY || 'monigrid/status';
  const token = process.env.GITHUB_TOKEN || '';

  const previous = await readJsonSafe(STATUS_PATH, { services: [] });
  const prevById = new Map((previous.services || []).map((s) => [s.id, s]));

  const results = await Promise.all(TARGETS.map((target) => probeTarget(target)));

  const services = results.map((res) => {
    const prev = prevById.get(res.id);
    const days = updateRollingDays(prev?.days || [], res.status, res.latencyMs, todayUtc);
    return {
      ...res,
      uptime90dPct: computeUptimePct(days),
      days,
    };
  });

  let incidents = [];
  let incidentsSynced = true;
  try {
    incidents = await fetchIncidents(repo, token);
  } catch (err) {
    incidentsSynced = false;
    const cached = await readJsonSafe(INCIDENTS_PATH, { incidents: [] });
    incidents = cached.incidents || [];
    console.warn(`Warning: failed to refresh GitHub incidents (${err.message}); keeping cached list.`);
  }

  const activeIncidents = incidents.filter((i) => i.state === 'open');
  const overall = computeOverallStatus(services, activeIncidents);
  const uptimes = services.map((s) => s.uptime90dPct).filter((v) => typeof v === 'number');
  const overallUptime90dPct = uptimes.length
    ? Number((uptimes.reduce((a, b) => a + b, 0) / uptimes.length).toFixed(2))
    : null;

  const statusPayload = {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    checkIntervalMinutes: 15,
    overall,
    overallUptime90dPct,
    services,
  };

  const incidentsPayload = {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    repo,
    synced: incidentsSynced,
    incidents,
  };

  await writeFile(STATUS_PATH, `${JSON.stringify(statusPayload, null, 2)}\n`, 'utf8');
  await writeFile(INCIDENTS_PATH, `${JSON.stringify(incidentsPayload, null, 2)}\n`, 'utf8');

  console.log(
    `Updated status.json (${overall.state}) — ` +
      services.map((s) => `${s.id}=${s.status}[${s.httpCode},${s.latencyMs}ms]`).join(' '),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
