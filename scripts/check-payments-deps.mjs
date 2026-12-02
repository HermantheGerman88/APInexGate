import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const pglite = join(root, 'payments', 'node_modules', '@electric-sql', 'pglite')

if (!existsSync(pglite)) {
  console.error('Payments dependencies are missing. Run: cd payments && npm ci')
  process.exit(1)
}
