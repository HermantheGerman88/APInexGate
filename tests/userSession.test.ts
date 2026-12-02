import assert from 'node:assert/strict'
import test from 'node:test'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import { registerRoutes } from '../server/routes.js'
import { createUserSession, USER_SESSION_COOKIE } from '../server/auth.js'
import { db, id, nowIso } from '../server/db.js'

async function sessionApp() {
  const app = Fastify()
  await app.register(cookie)
  await registerRoutes(app)
  return app
}

test('user session: guests get 200 with an explicit anonymous state', async () => {
  const app = await sessionApp()
  try {
    const res = await app.inject({ method: 'GET', url: '/api/user/session' })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json(), {
      authenticated: false,
      user: null,
      expiresAt: null,
    })
    assert.equal(res.headers['cache-control'], 'no-store')
  } finally {
    await app.close()
  }
})

test('user session: an unknown cookie is treated as a guest and is not cached', async () => {
  const app = await sessionApp()
  try {
    const res = await app.inject({
      method: 'GET',
      url: '/api/user/session',
      headers: { cookie: `${USER_SESSION_COOKIE}=unknown-session` },
    })
    assert.equal(res.statusCode, 200)
    assert.equal(res.json().authenticated, false)
    assert.equal(res.json().user, null)
    assert.equal(res.headers['cache-control'], 'no-store')
  } finally {
    await app.close()
  }
})

test('user session: a valid customer session returns the public user', async () => {
  const app = await sessionApp()
  const userId = id('usr')
  const email = `${userId}@example.invalid`
  db.prepare(`
    INSERT INTO users (id, name, email, plan, status, balance_tokens, requests, created_at)
    VALUES (?, 'Session User', ?, 'default', 'active', 1000000, 0, ?)
  `).run(userId, email, nowIso())
  const { sessionId } = createUserSession(userId)
  try {
    const res = await app.inject({
      method: 'GET',
      url: '/api/user/session',
      headers: { cookie: `${USER_SESSION_COOKIE}=${sessionId}` },
    })
    assert.equal(res.statusCode, 200)
    const body = res.json()
    assert.equal(body.authenticated, true)
    assert.equal(body.user.id, userId)
    assert.equal(body.user.email, email)
    assert.equal(res.headers['cache-control'], 'no-store')

    const me = await app.inject({
      method: 'GET',
      url: '/api/user/me',
      headers: { cookie: `${USER_SESSION_COOKIE}=${sessionId}` },
    })
    assert.equal(me.statusCode, 200)
    assert.equal(me.json().user.id, userId)
    assert.equal(me.headers['cache-control'], 'no-store')
  } finally {
    db.prepare('DELETE FROM user_sessions WHERE id = ?').run(sessionId)
    db.prepare('DELETE FROM users WHERE id = ?').run(userId)
    await app.close()
  }
})

test('user session: /api/user/me keeps the existing 401 contract for guests', async () => {
  const app = await sessionApp()
  try {
    const res = await app.inject({ method: 'GET', url: '/api/user/me' })
    assert.equal(res.statusCode, 401)
    assert.equal(res.headers['cache-control'], 'no-store')
  } finally {
    await app.close()
  }
})

test('user session: an expired session is removed and treated as a guest', async () => {
  const app = await sessionApp()
  const userId = id('usr')
  db.prepare(`
    INSERT INTO users (id, name, email, plan, status, balance_tokens, requests, created_at)
    VALUES (?, 'Expired Session User', ?, 'default', 'active', 1000000, 0, ?)
  `).run(userId, `${userId}@example.invalid`, nowIso())
  const { sessionId } = createUserSession(userId)
  db.prepare('UPDATE user_sessions SET expires_at = ? WHERE id = ?').run(
    new Date(Date.now() - 60_000).toISOString(),
    sessionId,
  )
  try {
    const res = await app.inject({
      method: 'GET',
      url: '/api/user/session',
      headers: { cookie: `${USER_SESSION_COOKIE}=${sessionId}` },
    })
    assert.equal(res.statusCode, 200)
    assert.equal(res.json().authenticated, false)
    assert.equal(
      db.prepare('SELECT id FROM user_sessions WHERE id = ?').get(sessionId),
      undefined,
    )
  } finally {
    db.prepare('DELETE FROM user_sessions WHERE id = ?').run(sessionId)
    db.prepare('DELETE FROM users WHERE id = ?').run(userId)
    await app.close()
  }
})

test('user session: a suspended user is rejected as a guest and the session is removed', async () => {
  const app = await sessionApp()
  const userId = id('usr')
  db.prepare(`
    INSERT INTO users (id, name, email, plan, status, balance_tokens, requests, created_at)
    VALUES (?, 'Suspended Session User', ?, 'default', 'suspended', 1000000, 0, ?)
  `).run(userId, `${userId}@example.invalid`, nowIso())
  const { sessionId } = createUserSession(userId)
  try {
    const res = await app.inject({
      method: 'GET',
      url: '/api/user/session',
      headers: { cookie: `${USER_SESSION_COOKIE}=${sessionId}` },
    })
    assert.equal(res.statusCode, 200)
    assert.equal(res.json().authenticated, false)
    assert.equal(
      db.prepare('SELECT id FROM user_sessions WHERE id = ?').get(sessionId),
      undefined,
    )
  } finally {
    db.prepare('DELETE FROM user_sessions WHERE id = ?').run(sessionId)
    db.prepare('DELETE FROM users WHERE id = ?').run(userId)
    await app.close()
  }
})
