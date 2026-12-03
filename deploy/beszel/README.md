# Beszel monitoring for APInex

The active Beszel hub on this PC is `beszel.exe serve --http 0.0.0.0:8091 --dir D:\tools\beszel\data`.
Port 8090 also answers as Beszel, but it is a separate VM instance; use **8091**.
The hub binds all interfaces; do not expose 8091 through the router/firewall.
The VPS agent uses a loopback-only reverse tunnel, not a public hub URL.

## What Beszel can and cannot show

- It shows **running** Docker/Podman containers. Stopped containers are not requested by the agent, so they cannot be "added" from the UI.
- The agent discovers containers from the Docker-compatible API. There is no per-container registration.
- Docker Desktop must be running and its socket reachable. On this PC `DOCKER_HOST` points at `tcp://192.168.148.10:2375`, which currently times out because Docker Desktop is not running.
- Podman works through its Docker-compatible API. On Windows it is a named pipe; Beszel's agent speaks unix/TCP only, so `podman-docker-proxy.mjs` bridges it to loopback TCP.

## Add a system (one command)

```sh
node deploy/beszel/beszel-add-system.mjs \
  --name vps-apinex \
  --host 130.61.241.203 \
  --port 45876 \
  --out deploy/.env.beszel-vps \
  --apply
```

The helper logs in with `D:/tools/beszel/data/.dashboard-credential` (override with
`--credential` or `BESZEL_CREDENTIAL`), creates the system plus a fingerprint token,
and writes a gitignored env file. It never prints the token or hub key. Re-running
the same name is idempotent and reuses the existing token.

The env file contains `BESZEL_HUB_URL`, `BESZEL_HUB_KEY`, `BESZEL_AGENT_TOKEN`,
`BESZEL_AGENT_NAME` and `BESZEL_AGENT_LISTEN`.

## VPS

The hub is on a private PC, so the VPS agent reaches it through a reverse SSH
tunnel (the hub itself is not exposed publicly):

```sh
# Windows, keep this running
ssh -N -R 8091:127.0.0.1:8091 \
  -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
  -i C:/Users/BillGates/.ssh/oracle_key ubuntu@130.61.241.203
```

Then on the VPS:

```sh
cd /home/ubuntu/apinex
docker run -d --name beszel-agent --restart unless-stopped --network host \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v beszel_agent_data:/var/lib/beszel-agent \
  --env-file deploy/.env.beszel-vps \
  henrygd/beszel-agent@sha256:343254226ae57a5cc6f8c23c755b1464730aba2abc7043116a2e222711ec6e1a
```

`BESZEL_HUB_URL` in that env file must be `http://127.0.0.1:8091` (the VPS end of
the tunnel). Without the tunnel the agent stays down; the hub is never exposed to
the internet for this.

## Podman on Windows

```sh
# terminal 1: bridge the Podman named pipe to loopback TCP
node deploy/beszel/podman-docker-proxy.mjs --port 23750

# terminal 2: second agent, with its own system/token and DOCKER_HOST
node deploy/beszel/run-local-agent.mjs \
  --out deploy/.env.beszel-podman \
  --docker-host tcp://127.0.0.1:23750
```

Create the second system first:

```sh
node deploy/beszel/beszel-add-system.mjs \
  --name windows-podman \
  --host 127.0.0.1 \
  --port 45877 \
  --listen 45877 \
  --out deploy/.env.beszel-podman \
  --apply
```

## Security

- `deploy/.env.beszel-*` is gitignored and written with mode `0600` where the OS supports it.
- The proxy listens on `127.0.0.1` only.
- The reverse tunnel binds the hub to the VPS loopback only; do not add `GatewayPorts`.
- Rotate a token by deleting the fingerprint record in the hub and re-running the helper.
