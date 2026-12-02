import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// The payments service (payments/) was ported from the cloud repo. These checks
// guard the glue that is easy to break without noticing: the nginx proxy, the
// rate-limit zone, the compose overlays, the build context and the credit form.
// They are static on purpose — Docker is not required to run them.

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (...parts: string[]) => readFileSync(join(ROOT, ...parts), 'utf8').replaceAll('\r', '')

test('nginx forwards /api/payments/ without breaking the site-only start', () => {
  const conf = read('deploy', 'nginx.conf')
  const start = conf.indexOf('location /api/payments/')
  assert.ok(start !== -1, 'location /api/payments/ fehlt in deploy/nginx.conf')
  assert.ok(start < conf.indexOf('location / {'), 'Payments-Location muss vor dem Clean-URL-Fallback stehen')

  const block = conf.slice(start, conf.indexOf('location / {', start))
  assert.match(block, /proxy_pass http:\/\/\$payments_upstream;/, 'proxy_pass muss die Variable nutzen')
  assert.match(block, /resolver 127\.0\.0\.11/, 'Docker-DNS-Resolver fehlt (sonst startet nginx ohne Payments nicht)')
  assert.match(block, /set \$payments_upstream payments:8090;/, 'Upstream muss der Compose-Service sein')
  assert.match(block, /limit_req zone=payments burst=120 nodelay;/, 'eigene Zone für Webhooks fehlt')
  assert.match(block, /Cache-Control "no-store"/, 'Checkout-Antworten dürfen nicht gecacht werden')
  assert.match(block, /proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;/, 'XFF muss die aufgelöste Client-IP anhängen')

  // The payments service rate-limits per the last XFF entry. Without real_ip,
  // nginx would append the TLS proxy's own address and every client would
  // share one bucket. Only loopback and the Docker bridge may set XFF.
  const serverHead = conf.slice(conf.indexOf('server {'), conf.indexOf('location /_astro/'))
  assert.match(serverHead, /real_ip_header X-Forwarded-For;/, 'Client-IP hinter dem lokalen Proxy fehlt')
  assert.match(serverHead, /real_ip_recursive on;/)
  const trusted = serverHead
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('set_real_ip_from '))
  assert.deepEqual(
    trusted,
    ['set_real_ip_from 127.0.0.1;', 'set_real_ip_from 172.16.0.0/12;'],
    'nur Loopback und Docker-Bridge dürfen X-Forwarded-For setzen',
  )

  assert.match(read('deploy', 'ratelimit-zones.conf'), /zone=payments:10m rate=30r\/s;/)
})

test('compose overlays match what deploy.sh and the proxy expect', () => {
  const payments = read('deploy', 'docker-compose.payments.yml')
  assert.match(payments, /context: \./, 'Build-Context muss das Repo-Root sein')
  assert.match(payments, /dockerfile: payments\/Dockerfile/)
  assert.match(payments, /path: \.\/deploy\/\.env\.payments/, 'Secrets kommen aus deploy/.env.payments')
  assert.match(payments, /127\.0\.0\.1:8090:8090/)
  assert.match(payments, /depends_on:[\s\S]*?db:/, 'Payments braucht die Datenbank')

  const db = read('deploy', 'docker-compose.db.yml')
  assert.match(db, /^  adminer:/m, 'Adminer fehlt (deploy.sh startet db adminer)')
  assert.match(db, /\.\/deploy\/db:\/docker-entrypoint-initdb\.d:ro/, 'Schema-Init muss gemountet sein')
  assert.match(db, /pg-backups:\/backups/, 'Backup-Volume fehlt (deploy/cron/apinex-backup)')
  assert.match(db, /^  pg-backups:/m)

  const script = read('deploy.sh')
  assert.match(script, /WITH_PAYMENTS/)
  const root = script.indexOf('-f docker-compose.yml')
  const overlay = script.indexOf('-f deploy/docker-compose.payments.yml')
  assert.ok(root !== -1 && overlay !== -1 && root < overlay, 'Compose: Root-Datei muss vor dem Overlay stehen')
})

test('the payments image build context contains the service and the migrations', () => {
  const ignore = read('.dockerignore').split('\n').map((line) => line.trim())
  assert.ok(ignore.includes('payments/test'), 'payments/test sollte aus dem Image-Kontext bleiben')
  assert.ok(ignore.includes('**/node_modules'), 'verschachtelte node_modules müssen ignoriert werden')
  assert.ok(!ignore.includes('payments'), 'payments/ darf nicht aus dem Build-Context fliegen (COPY payments/*)')

  // Live state and operator secrets must never reach the Docker daemon or the
  // build-stage layer; the final images only copy dist / payments + deploy/db.
  for (const pattern of [
    'data',
    'providers.json',
    'models.json',
    'proxy.txt',
    'deploy/msmtp/msmtprc',
    'deploy/msmtp/password',
    'deploy/alertmanager/alertmanager.yml',
    'deploy/alertmanager/smtp-password',
  ]) {
    assert.ok(ignore.includes(pattern), `${pattern} muss aus dem Build-Context bleiben`)
  }

  const dockerfile = read('payments', 'Dockerfile')
  assert.match(dockerfile, /COPY payments\/package\.json payments\/package-lock\.json/)
  assert.match(dockerfile, /COPY deploy\/db \/app\/deploy\/db/, 'Migrationen müssen im Image landen')
})

test('the site image builds the Astro site, not the gate bundle', () => {
  const dockerfile = read('Dockerfile')
  // conf.d/*.conf is included alphabetically. default.conf uses the JSON log
  // format and the rate-limit zones, so both files must sort before it — this
  // exact ordering bug made the container restart-loop on the VPS.
  assert.match(
    dockerfile,
    /COPY deploy\/log-format-json\.conf \/etc\/nginx\/conf\.d\/00-log-format-json\.conf/,
    'log_format muss als 00-… vor default.conf geladen werden',
  )
  assert.match(
    dockerfile,
    /COPY deploy\/ratelimit-zones\.conf \/etc\/nginx\/conf\.d\/01-ratelimit-zones\.conf/,
    'limit_req_zone muss als 01-… vor default.conf geladen werden',
  )
  assert.match(dockerfile, /RUN npm run build:site/, 'Dockerfile muss build:site ausführen (build ist der Gate-Bundle)')
  assert.match(dockerfile, /COPY --from=build \/app\/dist \/usr\/share\/nginx\/html/, 'nginx muss das Astro-dist erhalten')

  const pkg = JSON.parse(read('package.json'))
  assert.match(pkg.scripts['build:site'], /astro build/)
  for (const dep of ['astro', '@astrojs/react', '@astrojs/sitemap', '@tailwindcss/vite', 'tailwindcss']) {
    assert.ok(pkg.dependencies[dep], `${dep} muss deklariert sein, sonst scheitert npm ci + build:site`)
  }
  assert.match(pkg.scripts.build, /vite build/, 'der Gate-Build bleibt der Standard-build')
})

test('the credit page talks to the proxied payments API', () => {
  const form = read('src', 'components', 'BuyCreditForm.tsx')
  assert.match(form, /'\/api\/payments\/public\/checkout'/)
  assert.match(form, /`\/api\/payments\/public\/orders\/\$\{id\}`/)
  for (const page of [['src', 'pages', 'credit.astro'], ['src', 'pages', 'de', 'credit.astro'], ['src', 'pages', 'zh', 'credit.astro']]) {
    assert.match(read(...page), /BuyCreditForm/, `${page.join('/')} muss das Formular einbinden`)
  }
})
