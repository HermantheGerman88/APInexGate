// The alerting chain is invisible to `docker compose config`: Prometheus only
// learns where Alertmanager lives from its `alerting:` block, and the
// Alertmanager container only finds a config if the mounted directory and the
// --config.file flag agree. The third check covers the failure that produces no
// error at all: rename an alert and its inhibit rule keeps matching nothing.

import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const read = (...parts) => readFileSync(join(ROOT, ...parts), 'utf8').replaceAll('\r', '')

// One compose service: from `  name:` to the next 2-space key or top-level key.
function serviceBlock(compose, name) {
  const lines = compose.split('\n')
  const start = lines.findIndex((line) => line === `  ${name}:`)
  assert.notEqual(start, -1, `Service ${name} fehlt im Compose-File`)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^( {2}\S|\S)/.test(line))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n')
}

test('Prometheus schickt Alarme an den Alertmanager des Overlays', () => {
  const prometheus = read('deploy', 'prometheus.yml')
  // Column 0 matters: an indented `alerting:` would belong to another block and
  // Prometheus would ignore it without a word.
  const block = prometheus.match(/^alerting:\n(?:[ \t].*\n|\n)*/m)?.[0] ?? ''
  assert.ok(block, 'deploy/prometheus.yml hat keinen alerting:-Block auf Spaltenposition 0')

  const targets = [...block.matchAll(/'([^']+)'/g)].map((match) => match[1])
  assert.equal(targets.length, 1, `alerting nennt ${targets.length} Ziele, erwartet genau eins`)

  const alertmanager = serviceBlock(read('deploy', 'docker-compose.monitoring.yml'), 'alertmanager')
  const [host, port] = targets[0].split(':')
  assert.equal(host, 'alertmanager', 'Ziel-Host muss der Service-Name im Overlay sein')
  assert.match(port ?? '', /^\d+$/, `Ziel ohne Port: ${targets[0]}`)
  assert.ok(
    alertmanager.includes(`'127.0.0.1:${port}:${port}'`),
    `Alertmanager veröffentlicht Port ${port} nicht auf Loopback`,
  )
})

test('das Overlay mountet die Config, die das README einrichtet', () => {
  const alertmanager = serviceBlock(read('deploy', 'docker-compose.monitoring.yml'), 'alertmanager')
  assert.match(
    alertmanager,
    /\.\/deploy\/alertmanager:\/etc\/alertmanager:ro/,
    'Verzeichnis-Mount fehlt — eine Einzeldatei lässt Docker bei fehlender Config ein leeres Verzeichnis anlegen',
  )

  const configPath = alertmanager.match(/--config\.file=([^'"\s]+)/)?.[1]
  assert.equal(configPath, '/etc/alertmanager/alertmanager.yml')

  // The example is the template the README copies; without it the documented
  // setup step cannot work.
  const examplePath = join(ROOT, 'deploy', 'alertmanager', 'alertmanager.yml.example')
  assert.ok(existsSync(examplePath), 'alertmanager.yml.example fehlt')
  const example = read('deploy', 'alertmanager', 'alertmanager.yml.example')

  // The password file lives in the same mounted directory, so it must be
  // referenced by its in-container path.
  const passwordFile = example.match(/smtp_auth_password_file:\s*'([^']+)'/)?.[1]
  const mountTarget = configPath.slice(0, configPath.lastIndexOf('/'))
  assert.ok(
    passwordFile?.startsWith(`${mountTarget}/`),
    `smtp_auth_password_file (${passwordFile}) liegt außerhalb des Mounts ${mountTarget}`,
  )

  // The setup command must create the file the mount expects; a renamed source
  // would leave the overlay mounting a directory without a config.
  const readme = read('deploy', 'alertmanager', 'README.md')
  assert.match(
    readme,
    /install -m \d+ deploy\/alertmanager\/alertmanager\.yml\.example[\s\\]+deploy\/alertmanager\/alertmanager\.yml/,
    'README kopiert die Vorlage nicht nach alertmanager.yml',
  )
})

test('Inhibit-Regeln und Routen nennen nur existierende Alarme und Empfänger', () => {
  const example = read('deploy', 'alertmanager', 'alertmanager.yml.example')
  const ruleNames = new Set(
    [...read('deploy', 'alert-rules.yml').matchAll(/^\s*-\s+alert:\s*(\S+)\s*$/gm)].map((m) => m[1]),
  )
  assert.ok(ruleNames.size > 0, 'keine alert:-Namen in alert-rules.yml gefunden')

  const inhibited = [...example.matchAll(/alertname=~?"([^"]+)"/g)].flatMap((m) => m[1].split('|'))
  assert.ok(inhibited.length > 0, 'keine inhibit_rules mit alertname gefunden')
  for (const name of inhibited) {
    assert.ok(ruleNames.has(name), `inhibit_rules nennt "${name}" — diese Regel gibt es nicht mehr`)
  }

  const receivers = new Set([...example.matchAll(/^\s*-\s+name:\s*'([^']+)'\s*$/gm)].map((m) => m[1]))
  const routed = [...example.matchAll(/^\s+receiver:\s*'([^']+)'\s*$/gm)].map((m) => m[1])
  assert.ok(routed.length >= 2, 'Haupt-Route und page-Route sollten je einen receiver nennen')
  for (const name of routed) {
    assert.ok(receivers.has(name), `Route zeigt auf unbekannten Receiver "${name}"`)
  }
})
