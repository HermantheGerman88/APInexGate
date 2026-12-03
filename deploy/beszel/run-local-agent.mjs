#!/usr/bin/env node
/**
 * Run a Beszel agent with secrets read from a generated env file.
 *
 * The agent token and hub key never appear in argv, process listings, or this
 * script's output. Use one env file per system so a second agent (for example
 * the Podman one) does not overwrite the Windows-host agent.
 */
import fs from 'node:fs'
import { spawn } from 'node:child_process'

const args = parseArgs(process.argv.slice(2))
const envFile = args.out || args['env-file']
const binary =
  args.binary || process.env.BESZEL_AGENT_BINARY || 'D:/tools/beszel/beszel-agent_windows_amd64/beszel-agent.exe'
const dockerHost = args['docker-host']

if (!envFile) {
  console.error('run-local-agent: missing --out <path>')
  process.exit(1)
}

const values = {}
for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
  const match = line.match(/^([A-Z0-9_]+)=(.*)$/)
  if (match) values[match[1]] = match[2]
}

if (!values.BESZEL_AGENT_TOKEN || !values.BESZEL_HUB_KEY) {
  console.error('run-local-agent: env file is missing BESZEL_AGENT_TOKEN or BESZEL_HUB_KEY')
  process.exit(1)
}

const child = spawn(binary, [], {
  env: {
    ...process.env,
    KEY: values.BESZEL_HUB_KEY,
    TOKEN: values.BESZEL_AGENT_TOKEN,
    HUB_URL: values.BESZEL_HUB_URL,
    LISTEN: values.BESZEL_AGENT_LISTEN || '45876',
    ...(dockerHost ? { DOCKER_HOST: dockerHost } : {}),
  },
  stdio: 'inherit',
})

child.on('exit', (code, signal) => {
  if (signal) console.error(`run-local-agent: agent exited on ${signal}`)
  process.exit(code ?? 1)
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
