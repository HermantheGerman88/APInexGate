# OpenRouter MCP

OpenRouter runs a remote MCP server at `https://mcp.openrouter.ai/mcp`. It is a
**development-time lookup tool** for coding assistants, not a runtime dependency
of the APInex site.

## What it is good for

- `list-models` / `get-model`: live model catalog, prices, context, capabilities
- `list-model-endpoints` / `list-providers`: which providers serve a model and at what price/latency
- `list-image-models` and image endpoints
- live credit/usage and documentation search
- `send-message` / `generate-image`: **billable** test calls, not for production traffic

Use it to check whether the hand-maintained catalog is stale. Do not call MCP
from the website or server; those must use the normal REST APIs.

## Connect

The repo contains a `.mcp.json` entry for Claude Code-compatible clients:

```json
{
  "mcpServers": {
    "openrouter": {
      "type": "http",
      "url": "https://mcp.openrouter.ai/mcp"
    }
  }
}
```

Then authenticate once in the client:

```sh
claude mcp add --transport http openrouter mcp.openrouter.ai/mcp
claude mcp login openrouter
```

Codex CLI:

```sh
codex mcp add openrouter --url mcp.openrouter.ai/mcp
codex mcp login openrouter
```

Cursor uses `~/.cursor/mcp.json` or `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "openrouter": {
      "url": "https://mcp.openrouter.ai/mcp"
    }
  }
}
```

OpenCode uses the `mcp` key:

```json
{
  "mcp": {
    "openrouter": {
      "type": "remote",
      "url": "https://mcp.openrouter.ai/mcp",
      "enabled": true
    }
  }
}
```

The first login opens OpenRouter's consent page and creates a dedicated key for
this connection. It is separate from other keys, starts with a **$10 spend cap**
(editable during approval) and expires within **7 days**. A shorter maximum key
lifetime in the OpenRouter account/organization privacy settings also applies.
Disconnect or revoke the key at any time.

## Why the site does not use it

- MCP is an OAuth-protected agent protocol, not a stable server-to-server API.
- The production catalog is served by the gate: `GET /api/public/models`
  (`https://apinex.bond/api/public/models`), with the checked-in JSON fallback.
- A model lookup at request time would add an external dependency and an auth
  token to the public site.

The MCP is useful for the next catalog refresh: compare `list-models` output with
`src/data/models.json` and update prices/capabilities deliberately.

## Secrets

OAuth is preferred. If a client cannot do OAuth, it can send
`Authorization: Bearer <OPENROUTER_API_KEY>`; keep that key in the client's
secret store, never in `.mcp.json`, the repo, or `PUBLIC_*` variables.
