# MoniGrid Status (`status.monigrid.com`)

Independent, zero-server status page for [MoniGrid](https://monigrid.com), hosted on GitHub Pages so status updates stay reachable even during a MoniGrid infrastructure outage.

## How it works

- **External Probes:** `.github/workflows/check.yml` runs every 15 minutes on GitHub-hosted runners, probes `monigrid.com` endpoints with `scripts/check.mjs` (zero external dependencies), and updates rolling 90-day history in `docs/status.json`.
- **Incidents & Maintenance:** Powered by GitHub Issues in this repository.
  - Open an issue labeled **`incident`** to publish it on the status page immediately.
  - Add a severity label to update the overall status banner:
    - `outage` — Major Service Outage (red)
    - `degraded` — Degraded Performance (amber)
    - `maintenance` — Scheduled Maintenance (blue)
  - Post comments on the issue for updates; close the issue when resolved to move it to **Past Incidents**.
- **Machine-Readable Feed:** `https://status.monigrid.com/status.json` and `https://status.monigrid.com/incidents.json`.

## Local verification

```bash
node --test scripts/check.test.mjs
node scripts/check.mjs
```
