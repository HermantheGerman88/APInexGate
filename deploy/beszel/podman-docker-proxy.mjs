#!/usr/bin/env node
/**
 * Expose the Podman machine's Docker-compatible API over loopback TCP.
 *
 * Podman Desktop on Windows publishes the engine on the named pipe
 * \\.\pipe\podman-machine-default. Beszel's Windows agent only understands
 * unix/tcp/http(s) DOCKER_HOST values, so this bridge accepts TCP on
 * 127.0.0.1:23750 and forwards the raw HTTP stream to the named pipe.
 *
 * Run it next to the agent. It is intentionally loopback-only; the pipe is
 * local to this Windows account.
 */
import net from 'node:net'

const args = parseArgs(process.argv.slice(2))
const port = Number(args.port || process.env.BESZEL_PODMAN_PROXY_PORT || 23750)
const pipe = args.pipe || process.env.BESZEL_PODMAN_PIPE || '\\\\.\\pipe\\podman-machine-default'

const server = net.createServer((client) => {
  client.setNoDelay(true)
  const upstream = net.connect(pipe)
  upstream.setNoDelay(true)

  const close = () => {
    client.destroy()
    upstream.destroy()
  }
  client.on('error', close)
  upstream.on('error', (error) => {
    console.error(`podman-docker-proxy: upstream ${pipe} failed: ${error.message}`)
    close()
  })
  client.on('close', close)
  upstream.on('close', close)
  client.pipe(upstream)
  upstream.pipe(client)
})

server.on('error', (error) => {
  console.error(`podman-docker-proxy: ${error.message}`)
  process.exit(1)
})

server.listen(port, '127.0.0.1', () => {
  console.log(`podman-docker-proxy: http://127.0.0.1:${port} -> ${pipe}`)
})

function parseArgs(argv) {
  const result = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    result[arg.slice(2)] = argv[++i]
  }
  return result
}
