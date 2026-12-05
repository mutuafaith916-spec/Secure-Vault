import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import type { DataSource } from 'typeorm'
import type { EnvironmentConfig } from '../src/config/environment.js'
import { EmailVerificationToken } from '../src/entities/EmailVerificationToken.js'
import { User, UserRole } from '../src/entities/User.js'
import {
  hashUserPassword,
  loginUser,
  requestEmailVerification,
  verifyEmailAddress,
  type EmailTransportFactory,
} from '../src/services/auth.service.js'
import { HttpError } from '../src/types/http.js'

const accessSecret = 'securevault-email-verification-access-secret'
const environment: EnvironmentConfig = {
  nodeEnv: 'test',
  port: 3000,
  corsOrigin: 'http://localhost:5173',
  databaseUrl: '',
  jwtAccessSecret: accessSecret,
  jwtRefreshSecret: 'securevault-email-verification-refresh-secret',
  smtpHost: 'smtp.gmail.com',
  smtpPort: 587,
  smtpUser: 'sender@example.test',
  smtpPassword: 'test-app-password',
  smtpFrom: 'SecureVault <sender@example.test>',
  securityAlertEmails: [],
}
const userId = 'c213a2f9-3d3d-4c12-9abe-541022f860de'

function createFixture() {
  const user = {
    id: userId,
    fullName: 'Test User',
    email: 'test@example.com',
    passwordHash: '',
    role: UserRole.USER,
    authVersion: 0,
    emailVerifiedAt: null,
    failedLoginAttempts: 0,
    loginLockedUntil: null,
    mfaSecret: null,
    mfaEnabled: false,
    mfaLastUsedStep: '-1',
  } as User
  const tokens: EmailVerificationToken[] = []
  const userRepository = {
    async findOne(options: { where: Partial<User> }) {
      if (options.where.id && options.where.id !== user.id) return null
      if (options.where.email && options.where.email !== user.email) return null
      return user
    },
    async save(value: User) {
      Object.assign(user, value)
      return user
    },
  }
  const tokenRepository = {
    async findOne(options: { where: Partial<EmailVerificationToken>; order?: { createdAt: 'DESC' } }) {
      const { where } = options
      const matches = tokens.filter((token) =>
        (!where.id || token.id === where.id) &&
        (!where.userId || token.userId === where.userId) &&
        (!where.tokenHash || token.tokenHash === where.tokenHash) &&
        (where.usedAt === undefined || token.usedAt === null),
      )
      if (options.order?.createdAt === 'DESC') {
        matches.sort((first, second) => second.createdAt.getTime() - first.createdAt.getTime())
      }
      return matches[0] ?? null
    },
    async findOneBy(where: Partial<EmailVerificationToken>) {
      return tokens.find((token) => token.tokenHash === where.tokenHash) ?? null
    },
    create(value: Partial<EmailVerificationToken>) {
      return {
        id: `verification-${tokens.length + 1}`,
        createdAt: new Date(),
        ...value,
      } as EmailVerificationToken
    },
    async save(value: EmailVerificationToken) {
      const existing = tokens.findIndex((token) => token.id === value.id)
      if (existing >= 0) tokens[existing] = value
      else tokens.push(value)
      return value
    },
    async update(criteria: { userId: string }, value: Partial<EmailVerificationToken>) {
      for (const token of tokens) {
        if (token.userId === criteria.userId && token.usedAt === null) {
          Object.assign(token, value)
        }
      }
      return { affected: 1 }
    },
  }
  const manager = {
    getRepository(entity: typeof User | typeof EmailVerificationToken) {
      return entity === User ? userRepository : tokenRepository
    },
  }
  let transactionTail = Promise.resolve()
  const dataSource = {
    async transaction<T>(callback: (transactionManager: typeof manager) => Promise<T>) {
      const previous = transactionTail
      let release = () => {}
      transactionTail = new Promise<void>((resolve) => {
        release = resolve
      })
      await previous
      try {
        return await callback(manager)
      } finally {
        release()
      }
    },
  } as unknown as DataSource
  return { dataSource, user, tokens }
}

function createTransport(
  deliver: (message: { to: string; text: string; html: string }) => Promise<{ accepted: string[] }>,
) {
  const messages: Array<{ to: string; text: string; html: string }> = []
  const factory: EmailTransportFactory = (options) => {
    assert.equal(options.host, 'smtp.gmail.com')
    assert.equal(options.port, 587)
    assert.equal(options.auth.user, 'sender@example.test')
    return {
      async sendMail(message) {
        messages.push(message)
        return deliver(message)
      },
      close() {},
    }
  }
  return { factory, messages }
}

function extractToken(message: { text: string }): string {
  const match = message.text.match(/verify-email\?token=([a-f0-9]{64})/)
  assert.ok(match)
  return match[1]
}

test('registration verification sends a random token and stores only its hash', async () => {
  const { dataSource, tokens } = createFixture()
  const mail = createTransport(async () => ({ accepted: ['test@example.com'] }))

  const result = await requestEmailVerification(dataSource, environment, ' TEST@example.com ', mail.factory)

  assert.equal(result.sent, true)
  assert.equal(mail.messages.length, 1)
  assert.equal(mail.messages[0].to, 'test@example.com')
  assert.match(mail.messages[0].subject, /Verify your SecureVault email/)
  const token = extractToken(mail.messages[0])
  assert.equal(tokens.length, 1)
  assert.equal(tokens[0].tokenHash, createHash('sha256').update(token).digest('hex'))
  assert.notEqual(tokens[0].tokenHash, token)
  assert.equal(tokens[0].expiresAt.getTime() - tokens[0].sentAt.getTime(), 24 * 60 * 60 * 1000)
})

test('verification email uses the configured phone-reachable frontend URL', async () => {
  const { dataSource } = createFixture()
  const mail = createTransport(async () => ({ accepted: ['test@example.com'] }))
  const mobileEnvironment = {
    ...environment,
    frontendUrl: 'http://192.168.0.25:5179',
  }

  await requestEmailVerification(dataSource, mobileEnvironment, 'test@example.com', mail.factory)

  assert.match(mail.messages[0].text, /http:\/\/192\.168\.0\.25:5179\/verify-email\?token=/)
})

test('registration verification delivery failure does not activate a token', async () => {
  const { dataSource, tokens } = createFixture()
  const mail = createTransport(async () => {
    throw new Error('SMTP authentication failed')
  })

  await assert.rejects(
    requestEmailVerification(dataSource, environment, 'test@example.com', mail.factory),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 503 &&
      error.message.includes('verification email could not be sent'),
  )
  assert.equal(tokens.length, 0)
})

test('email verification succeeds once and cannot be replayed', async () => {
  const { dataSource, user, tokens } = createFixture()
  const mail = createTransport(async () => ({ accepted: ['test@example.com'] }))
  await requestEmailVerification(dataSource, environment, user.email, mail.factory)
  const token = extractToken(mail.messages[0])

  await verifyEmailAddress(dataSource, token)
  assert.ok(user.emailVerifiedAt instanceof Date)
  assert.ok(tokens[0].usedAt instanceof Date)
  await assert.rejects(
    verifyEmailAddress(dataSource, token),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 400 &&
      error.message.includes('invalid or expired'),
  )
})

test('invalid and expired email verification tokens are rejected', async () => {
  const { dataSource, user, tokens } = createFixture()
  await assert.rejects(
    verifyEmailAddress(dataSource, 'not-a-token'),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  )

  const mail = createTransport(async () => ({ accepted: ['test@example.com'] }))
  await requestEmailVerification(dataSource, environment, user.email, mail.factory)
  const token = extractToken(mail.messages[0])
  tokens[0].expiresAt = new Date(Date.now() - 1000)
  await assert.rejects(
    verifyEmailAddress(dataSource, token),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  )
  assert.equal(user.emailVerifiedAt, null)
})

test('resend replaces the prior verification token only after delivery', async () => {
  const { dataSource, user, tokens } = createFixture()
  const mail = createTransport(async () => ({ accepted: ['test@example.com'] }))
  await requestEmailVerification(dataSource, environment, user.email, mail.factory)
  const firstToken = extractToken(mail.messages[0])
  tokens[0].sentAt = new Date(Date.now() - 61_000)

  await requestEmailVerification(dataSource, environment, user.email, mail.factory)
  const secondToken = extractToken(mail.messages[1])

  assert.equal(tokens.length, 2)
  assert.ok(tokens[0].usedAt instanceof Date)
  assert.equal(tokens[1].tokenHash, createHash('sha256').update(secondToken).digest('hex'))
  await assert.rejects(verifyEmailAddress(dataSource, firstToken))
  await verifyEmailAddress(dataSource, secondToken)
  assert.ok(user.emailVerifiedAt instanceof Date)
})

test('failed verification resend leaves the previous token valid and cooldown unchanged', async () => {
  const { dataSource, user, tokens } = createFixture()
  const initialMail = createTransport(async () => ({ accepted: ['test@example.com'] }))
  await requestEmailVerification(dataSource, environment, user.email, initialMail.factory)
  const originalToken = extractToken(initialMail.messages[0])
  const previousSentAt = new Date(Date.now() - 61_000)
  tokens[0].sentAt = previousSentAt

  const failedMail = createTransport(async () => {
    throw new Error('SMTP temporarily unavailable')
  })
  await assert.rejects(
    requestEmailVerification(dataSource, environment, user.email, failedMail.factory),
    (error: unknown) => error instanceof HttpError && error.statusCode === 503,
  )

  assert.equal(tokens.length, 1)
  assert.equal(tokens[0].sentAt, previousSentAt)
  await verifyEmailAddress(dataSource, originalToken)
  assert.ok(user.emailVerifiedAt instanceof Date)
})

test('verification resend enforces its cooldown without sending another message', async () => {
  const { dataSource, user } = createFixture()
  const mail = createTransport(async () => ({ accepted: ['test@example.com'] }))
  await requestEmailVerification(dataSource, environment, user.email, mail.factory)

  const result = await requestEmailVerification(dataSource, environment, user.email, mail.factory)

  assert.equal(result.sent, false)
  assert.equal(mail.messages.length, 1)
})

test('concurrent verification resends send only one message during the cooldown', async () => {
  const { dataSource, user, tokens } = createFixture()
  const mail = createTransport(async () => ({ accepted: ['test@example.com'] }))
  const results = await Promise.all([
    requestEmailVerification(dataSource, environment, user.email, mail.factory),
    requestEmailVerification(dataSource, environment, user.email, mail.factory),
  ])

  assert.equal(results.filter((result) => result.sent).length, 1)
  assert.equal(mail.messages.length, 1)
  assert.equal(tokens.length, 1)
})

test('login is blocked until email verification, then proceeds to email MFA', async () => {
  const { dataSource, user } = createFixture()
  user.passwordHash = await hashUserPassword('test-password')
  const queryBuilder = {
    addSelect: () => queryBuilder,
    setLock: () => queryBuilder,
    where: () => queryBuilder,
    getOne: async () => user,
  }
  const manager = {
    getRepository: () => ({
      createQueryBuilder: () => queryBuilder,
      save: async (value: User) => value,
    }),
  }
  const loginSource = {
    async transaction<T>(callback: (transactionManager: typeof manager) => Promise<T>) {
      return callback(manager)
    },
  } as unknown as DataSource

  await assert.rejects(
    loginUser(loginSource, environment, user.email, 'test-password'),
    (error: unknown) =>
      error instanceof HttpError &&
      error.statusCode === 403 &&
      error.message.includes('verify your email'),
  )

  user.emailVerifiedAt = new Date()
  const result = await loginUser(loginSource, environment, user.email, 'test-password')
  assert.equal(result.mfaRequired, true)
  assert.ok(result.challengeToken)
})
