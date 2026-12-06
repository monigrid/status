const REPO = 'monigrid/status';
const TOTAL_BARS = 90;

const bannerEl = document.getElementById('overall-banner');
const titleEl = document.getElementById('overall-title');
const detailEl = document.getElementById('overall-detail');
const uptimeEl = document.getElementById('overall-uptime');
const checkedEl = document.getElementById('last-checked');
const servicesEl = document.getElementById('services-list');
const activeSectionEl = document.getElementById('active-incidents-section');
const activeListEl = document.getElementById('active-incidents-list');
const pastListEl = document.getElementById('past-incidents-list');
const tooltipEl = document.getElementById('bar-tooltip');
const refreshBtn = document.getElementById('refresh-btn');

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatUtcTimestamp(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
  const rel = mins < 1 ? 'just now' : mins < 60 ? `${mins}m ago` : `${Math.round(mins / 60)}h ago`;
  const utc = d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  return `${rel} (${utc})`;
}

function formatShortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function last90UtcDates() {
  const dates = [];
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (let i = TOTAL_BARS - 1; i >= 0; i -= 1) {
    const d = new Date(today.getTime() - i * 86400000);
    dates.push(d.toISOString().slice(0, 10));
  }
  return dates;
}

function statusLabel(status) {
  if (status === 'operational') return 'Operational';
  if (status === 'degraded') return 'Degraded';
  return 'Disruption';
}

function dayState(entry) {
  if (!entry) return { cls: '', summary: 'No data recorded yet' };
  const ok = Number(entry.ok) || 0;
  const deg = Number(entry.degraded) || 0;
  const down = Number(entry.down) || 0;
  const total = ok + deg + down;
  if (total === 0) return { cls: '', summary: 'No data recorded yet' };
  const pct = (((ok + deg * 0.5) / total) * 100).toFixed(2);
  let cls = 'bar-ok';
  if (down > 0) cls = 'bar-down';
  else if (deg > 0) cls = 'bar-degraded';
  const avg = entry.avgLatencyMs ? ` · avg ${entry.avgLatencyMs} ms` : '';
  return {
    cls,
    summary: `${pct}% uptime (${total} check${total === 1 ? '' : 's'}${avg})`,
  };
}

function showTooltip(bar) {
  const date = bar.dataset.date;
  const summary = bar.dataset.summary;
  tooltipEl.innerHTML = `<div class="bar-tooltip-date">${escapeHtml(date)}</div><div class="bar-tooltip-meta">${escapeHtml(summary)}</div>`;
  tooltipEl.hidden = false;

  const rect = bar.getBoundingClientRect();
  const tipRect = tooltipEl.getBoundingClientRect();
  let left = rect.left + rect.width / 2 - tipRect.width / 2;
  left = Math.max(10, Math.min(left, window.innerWidth - tipRect.width - 10));
  const top = rect.top - tipRect.height - 8;
  tooltipEl.style.left = `${left}px`;
  tooltipEl.style.top = `${top > 8 ? top : rect.bottom + 8}px`;
}

function hideTooltip() {
  tooltipEl.hidden = true;
}

function renderServices(services) {
  const dates = last90UtcDates();
  servicesEl.innerHTML = services
    .map((svc) => {
      const byDate = new Map((svc.days || []).map((d) => [d.date, d]));
      const bars = dates
        .map((date) => {
          const { cls, summary } = dayState(byDate.get(date));
          return `<button type="button" class="uptime-bar ${cls}" data-date="${escapeHtml(date)}" data-summary="${escapeHtml(summary)}" aria-label="${escapeHtml(svc.name)} ${escapeHtml(date)}: ${escapeHtml(summary)}"></button>`;
        })
        .join('');

      const uptimeText =
        typeof svc.uptime90dPct === 'number' ? `${svc.uptime90dPct.toFixed(2)}% uptime` : 'Collecting baseline';
      const modeTag =
        svc.mode === 'access_gate'
          ? '<span class="service-mode-tag" title="Protected by pre-launch Cloudflare Access gate">Pre-launch gate</span>'
          : '';
      const latencyText = svc.latencyMs ? `${svc.latencyMs} ms` : '—';

      return `
        <article class="service-card">
          <div class="service-head">
            <div>
              <div class="service-title-row">
                <span class="service-name">${escapeHtml(svc.name)}</span>
                ${modeTag}
              </div>
              <p class="service-desc">${escapeHtml(svc.description)}</p>
            </div>
            <div class="service-status-wrap">
              <span class="service-latency mono">${escapeHtml(latencyText)}</span>
              <span class="status-badge badge-${escapeHtml(svc.status)}">${escapeHtml(statusLabel(svc.status))}</span>
            </div>
          </div>
          <div class="uptime-bars" role="group" aria-label="${escapeHtml(svc.name)} 90-day uptime history">
            ${bars}
          </div>
          <div class="uptime-legend mono">
            <span>90 days ago</span>
            <span class="uptime-legend-mid">${escapeHtml(uptimeText)}</span>
            <span>Today</span>
          </div>
        </article>
      `;
    })
    .join('');

  servicesEl.querySelectorAll('.uptime-bar').forEach((bar) => {
    bar.addEventListener('mouseenter', () => showTooltip(bar));
    bar.addEventListener('focus', () => showTooltip(bar));
    bar.addEventListener('mouseleave', hideTooltip);
    bar.addEventListener('blur', hideTooltip);
  });
}

function incidentSeverity(incident) {
  if (incident.state === 'closed') return 'resolved';
  const lower = (incident.labels || []).map((l) => l.toLowerCase());
  if (lower.includes('outage')) return 'outage';
  if (lower.includes('degraded')) return 'degraded';
  if (lower.includes('maintenance')) return 'maintenance';
  return 'degraded';
}

function renderIncidentCard(inc) {
  const sev = incidentSeverity(inc);
  const displayTags =
    inc.state === 'closed'
      ? ['resolved']
      : (inc.labels || []).filter((l) => l.toLowerCase() !== 'incident');
  const tagsHtml = (displayTags.length ? displayTags : ['investigating'])
    .map((tag) => `<span class="incident-tag tag-${escapeHtml(tag.toLowerCase())}">${escapeHtml(tag)}</span>`)
    .join('');
  const excerpt = (inc.body || '').trim().slice(0, 420);
  const metaParts = [`Opened ${formatShortDate(inc.createdAt)}`];
  if (inc.state === 'closed' && inc.closedAt) {
    metaParts.push(`Resolved ${formatShortDate(inc.closedAt)}`);
  } else if (inc.updatedAt) {
    metaParts.push(`Updated ${formatShortDate(inc.updatedAt)}`);
  }
  if (inc.comments > 0) {
    metaParts.push(`${inc.comments} update${inc.comments === 1 ? '' : 's'}`);
  }

  return `
    <article class="incident-card sev-${escapeHtml(sev)}">
      <div class="incident-head">
        <h3 class="incident-title">
          <a href="${escapeHtml(inc.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(inc.title)}</a>
        </h3>
        <div class="incident-tags">${tagsHtml}</div>
      </div>
      ${excerpt ? `<p class="incident-body">${escapeHtml(excerpt)}</p>` : ''}
      <div class="incident-meta mono">
        ${metaParts.map((m) => `<span>${escapeHtml(m)}</span>`).join('')}
      </div>
    </article>
  `;
}

function renderIncidents(incidents) {
  const active = incidents.filter((i) => i.state === 'open');
  const past = incidents.filter((i) => i.state === 'closed');

  if (active.length > 0) {
    activeSectionEl.hidden = false;
    activeListEl.innerHTML = active.map(renderIncidentCard).join('');
  } else {
    activeSectionEl.hidden = true;
    activeListEl.innerHTML = '';
  }

  if (past.length > 0) {
    pastListEl.innerHTML = past.map(renderIncidentCard).join('');
  } else {
    pastListEl.innerHTML =
      '<p class="empty-state">No incidents reported. All monitored MoniGrid components have been operating normally.</p>';
  }
}

async function fetchLiveIncidentsFallback(cached) {
  try {
    const res = await fetch(
      `https://api.github.com/repos/${REPO}/issues?labels=incident&state=all&sort=updated&direction=desc&per_page=15`,
      { headers: { Accept: 'application/vnd.github+json' } },
    );
    if (!res.ok) return cached;
    const raw = await res.json();
    if (!Array.isArray(raw)) return cached;
    return raw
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
  } catch {
    return cached;
  }
}

async function loadStatus() {
  const bust = `?t=${Date.now()}`;
  try {
    const [statusRes, incRes] = await Promise.all([
      fetch(`./status.json${bust}`, { cache: 'no-store' }),
      fetch(`./incidents.json${bust}`, { cache: 'no-store' }).catch(() => null),
    ]);
    if (!statusRes.ok) throw new Error(`HTTP ${statusRes.status}`);
    const data = await statusRes.json();
    const cachedIncidents = incRes && incRes.ok ? (await incRes.json()).incidents || [] : [];

    bannerEl.className = `hero-status state-${data.overall?.state || 'operational'}`;
    titleEl.textContent = data.overall?.label || 'All Systems Operational';
    detailEl.textContent = data.overall?.detail || '';
    uptimeEl.textContent =
      typeof data.overallUptime90dPct === 'number' ? `${data.overallUptime90dPct.toFixed(2)}%` : '100.00%';
    checkedEl.textContent = formatUtcTimestamp(data.generatedAt);

    renderServices(data.services || []);
    renderIncidents(cachedIncidents);

    // Opportunistically refresh incidents live from GitHub Issues API
    const liveIncidents = await fetchLiveIncidentsFallback(cachedIncidents);
    if (liveIncidents !== cachedIncidents) {
      renderIncidents(liveIncidents);
    }
  } catch {
    bannerEl.className = 'hero-status state-degraded';
    titleEl.textContent = 'Unable to load latest telemetry';
    detailEl.textContent = 'Check your connection or click Refresh to try again.';
    servicesEl.innerHTML = '<p class="empty-state">Status telemetry could not be fetched.</p>';
  }
}

refreshBtn?.addEventListener('click', () => {
  refreshBtn.textContent = 'Refreshing…';
  loadStatus().finally(() => {
    refreshBtn.textContent = 'Refresh';
  });
});

loadStatus();
