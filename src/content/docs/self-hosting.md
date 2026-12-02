---
title: Self-hosting
description: "Run APInexGate on your own infrastructure — requirements, deployment shape and operating notes."
section: Operations
order: 30
updated: '2026-11-24'
---

The hosted API is a managed deployment of [APInexGate](https://github.com/Apinex-AI/APInexGate),
which you can also run yourself. Self-hosting is the right choice when data must stay in your
network, when you need a private model mix, or when you are building a white-label product.

## What APInexGate is

- A Fastify service with SQLite storage.
- OpenAI Chat Completions, Responses, Anthropic Messages and Decision endpoints.
- Subscription and usage accounting, with an operator dashboard.
- MIT licensed. The upstream `new-api` project it builds on is AGPL-3.0, so review both licenses
  before distributing a modified build.

## Requirements

| Component | Notes |
| --- | --- |
| Node.js | Current LTS; the repository's `package.json` is authoritative |
| SQLite | A file on a persistent volume; back it up, do not put it on ephemeral storage |
| Reverse proxy | Caddy, nginx or Traefik for TLS and streaming |
| Upstream keys | One key per provider you want to route to |

## Deployment shape

1. Clone the repository and install dependencies with the lockfile.
2. Copy the example environment file and fill in the upstream provider keys and your admin
   credentials. The repository README is the source of truth for variable names.
3. Start the service behind a reverse proxy and confirm `/v1/models` answers.
4. Create a key in the operator dashboard and send a test completion.
5. Put the SQLite file on a backed-up volume and schedule a nightly copy.

```bash
git clone https://github.com/Apinex-AI/APInexGate.git
cd APInexGate
npm ci
cp .env.example .env   # then edit .env
npm run build
npm start
```

Commands can differ between releases — read the README in the tag you deploy.

## Streaming through a proxy

Streaming is the usual self-hosting failure. For nginx:

```nginx
location /v1/ {
  proxy_pass http://apinexgate:3000;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_buffering off;
  proxy_read_timeout 300s;
}
```

## Operating notes

- **Backups.** SQLite is a single file: copy it while the service is stopped, or use the SQLite
  backup API. Test restoring it.
- **Upgrades.** Pin a tag, read the changelog, back up, then deploy. Schema changes happen.
- **Secrets.** Upstream provider keys live in the service environment, never in the dashboard's
  public settings.
- **Observability.** Keep access logs with status codes and latency; alert on 5xx rate and on
  upstream authentication failures.
- **Capacity.** One instance with SQLite is fine for a team. For horizontal scale you need a
  shared database and a plan for sessions — do not run two writers against one SQLite file.

## Hosted versus self-hosted

| | Hosted API | Self-hosted |
| --- | --- | --- |
| Setup | Key in two minutes | Infrastructure and upgrades |
| Billing | Per token or subscription | Your provider costs |
| Data path | Through APInex | Stays in your network |
| Support | Included best-effort, contractual on enterprise | Community and your own team |

If you want the self-hosted gateway operated for you, that is the enterprise deployment we
scope per engagement — see [Enterprise](/enterprise).
