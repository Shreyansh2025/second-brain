import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from '../controllers/authController.js'

const createMockRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    },
  }
  return res
}

test('register returns 403 when ALLOW_SIGNUP is unset or false', async () => {
  const previous = process.env.ALLOW_SIGNUP
  try {
    delete process.env.ALLOW_SIGNUP
    const resUnset = createMockRes()
    await register({ body: { name: 'Guest', email: 'guest@example.com', password: 'password123' } }, resUnset)
    assert.equal(resUnset.statusCode, 403)
    assert.equal(resUnset.body?.success, false)
    assert.equal(resUnset.body?.message, 'Public registration is disabled. Owner login only.')

    process.env.ALLOW_SIGNUP = 'false'
    const resFalse = createMockRes()
    await register({ body: { name: 'Guest', email: 'guest@example.com', password: 'password123' } }, resFalse)
    assert.equal(resFalse.statusCode, 403)
    assert.equal(resFalse.body?.message, 'Public registration is disabled. Owner login only.')
  } finally {
    if (previous === undefined) {
      delete process.env.ALLOW_SIGNUP
    } else {
      process.env.ALLOW_SIGNUP = previous
    }
  }
})

test('register passes ALLOW_SIGNUP guard when explicitly set to true', async () => {
  const previous = process.env.ALLOW_SIGNUP
  try {
    process.env.ALLOW_SIGNUP = 'true'
    const res = createMockRes()
    await register({ body: {} }, res)
    assert.equal(res.statusCode, 400)
    assert.equal(res.body?.message, 'Name, email and password are required')
  } finally {
    if (previous === undefined) {
      delete process.env.ALLOW_SIGNUP
    } else {
      process.env.ALLOW_SIGNUP = previous
    }
  }
})
