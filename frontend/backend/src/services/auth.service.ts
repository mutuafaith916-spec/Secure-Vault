import {
  createHmac,
  createHash,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from 'node:crypto'
import type { DataSource } from 'typeorm'
import { IsNull } from 'typeorm'
import jwt from 'jsonwebtoken'
import nodemailer from 'nodemailer'
import type { EnvironmentConfig } from '../config/environment.js'
import { EmailMfaChallenge } from '../entities/EmailMfaChallenge.js'
import { EmailVerificationToken } from '../entities/EmailVerificationToken.js'
import { RefreshToken } from '../entities/RefreshToken.js'
import { User } from '../entities/User.js'
import { HttpError } from '../types/http.js'
import type { SessionContext } from '../utils/sessionContext.js'
import { logger } from '../utils/logger.js'

const passwordKeyLength = 64
const accessTokenLifetime = '15m'
const mfaChallengeLifetime = '5m'
const emailMfaCodeLifetimeMs = 5 * 60 * 1000
const emailMfaResendDelayMs = 60 * 1000
const emailVerificationLifetimeMs = 24 * 60 * 60 * 1000
const maximumEmailMfaSends = 3
const maximumEmailMfaAttempts = 5
const persistentRefreshLifetimeMs = 7 * 24 * 60 * 60 * 1000
const sessionRefreshLifetimeMs = 12 * 60 * 60 * 1000
const maximumFailedLogins = 5
const loginLockoutMs = 15 * 60 * 1000

function derivePasswordKey(
  password: string,
  salt: string,
  keyLength: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, (error, key) => {
      if (error) {
        reject(error)
        return
      }

      resolve(key as Buffer)
    })
  })
}

async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split('$')

  if (
    parts.length !== 3 ||
    parts[0] !== 'scrypt' ||
    !/^[a-f0-9]{32}$/i.test(parts[1]) ||
    !/^[a-f0-9]{128}$/i.test(parts[2])
  ) {
    return false
  }

  const [, salt, savedKeyHex] = parts
  const savedKey = Buffer.from(savedKeyHex, 'hex')
  const suppliedKey = await derivePasswordKey(
    password,
    salt,
    passwordKeyLength,
  )

  return timingSafeEqual(savedKey, suppliedKey)
}

export async function hashUserPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex')
  const key = await derivePasswordKey(password, salt, passwordKeyLength)
  return `scrypt$${salt}$${key.toString('hex')}`
}

function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export async function loginUser(
  dataSource: DataSource,
  environment: EnvironmentConfig,
  email: string,
  password: string,
  rememberMe = false,
) {
  if (!environment.jwtAccessSecret || !environment.jwtRefreshSecret) {
    throw new HttpError(503, 'Authentication is not configured yet.')
  }

  const loginResult = await dataSource.transaction(async (manager) => {
    const user = await manager
      .getRepository(User)
      .createQueryBuilder('user')
      .addSelect('user.passwordHash')
      .setLock('pessimistic_write')
      .where('user.email = :email', { email: email.trim().toLowerCase() })
      .getOne()

    if (!user) {
      return { authenticated: false as const }
    }

    const now = new Date()
    if (user.loginLockedUntil && user.loginLockedUntil > now) {
      return { authenticated: false as const }
    }
    if (user.loginLockedUntil) {
      user.failedLoginAttempts = 0
      user.loginLockedUntil = null
    }

    if (!(await verifyPassword(password, user.passwordHash))) {
      user.failedLoginAttempts += 1
      if (user.failedLoginAttempts >= maximumFailedLogins) {
        user.loginLockedUntil = new Date(now.getTime() + loginLockoutMs)
      }
      await manager.getRepository(User).save(user)
      return { authenticated: false as const }
    }

    user.failedLoginAttempts = 0
    user.loginLockedUntil = null
    await manager.getRepository(User).save(user)

    if (!user.emailVerifiedAt) {
      return { authenticated: false as const, emailUnverified: true as const }
    }

    return { authenticated: true as const, user }
  })

  if (!loginResult.authenticated) {
    if ('emailUnverified' in loginResult && loginResult.emailUnverified) {
      throw new HttpError(403, 'Please verify your email address before signing in.')
    }
    throw new HttpError(401, 'Invalid email or password.')
  }
  const user = loginResult.user
  const challengeToken = jwt.sign(
    {
      tokenType: 'mfa-challenge',
      authVersion: user.authVersion,
      persistent: rememberMe,
    },
    environment.jwtAccessSecret,
    { subject: user.id, jwtid: randomUUID(), expiresIn: mfaChallengeLifetime },
  )

  return {
    mfaRequired: true as const,
    challengeToken,
    persistent: rememberMe,
  }
}

async function createSession(
  dataSource: DataSource,
  environment: EnvironmentConfig,
  user: User,
  rememberMe: boolean,
  context: SessionContext = {
    ipAddress: null,
    userAgent: null,
    deviceName: null,
    browserName: null,
  },
) {
  if (!environment.jwtAccessSecret || !environment.jwtRefreshSecret) {
    throw new HttpError(503, 'Authentication is not configured yet.')
  }
  const sessionId = randomUUID()
  const refreshExpiresAt = new Date(
    Date.now() + (rememberMe ? persistentRefreshLifetimeMs : sessionRefreshLifetimeMs),
  )
  const refreshToken = jwt.sign(
    {
      role: user.role,
      tokenType: 'refresh',
      persistent: rememberMe,
      authVersion: user.authVersion,
      sid: sessionId,
    },
    environment.jwtRefreshSecret,
    {
      subject: user.id,
      jwtid: randomBytes(16).toString('hex'),
      expiresIn: Math.floor((refreshExpiresAt.getTime() - Date.now()) / 1000),
    },
  )
  const accessToken = jwt.sign(
    { role: user.role, tokenType: 'access', authVersion: user.authVersion, sid: sessionId },
    environment.jwtAccessSecret,
    { subject: user.id, expiresIn: accessTokenLifetime },
  )

  const refreshTokens = dataSource.getRepository(RefreshToken)

  const savedToken = refreshTokens.create({
    userId: user.id,
    tokenHash: hashRefreshToken(refreshToken),
    expiresAt: refreshExpiresAt,
    revokedAt: null,
    persistent: rememberMe,
    sessionId,
    ...context,
    lastActivityAt: new Date(),
    revokedReason: null,
  })

  await refreshTokens.save(savedToken)

  return {
    user: {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      profession: user.profession,
      identityVerificationStatus: user.identityVerificationStatus,
    },
    accessToken,
    refreshToken,
    refreshExpiresAt,
    persistent: rememberMe,
    sessionId,
  }
}

type VerifiedEmailMfaChallenge = jwt.JwtPayload & {
  sub: string
  jti: string
  authVersion: number
  persistent: boolean
}

function verifyEmailMfaChallenge(
  environment: EnvironmentConfig,
  challengeToken: string,
): VerifiedEmailMfaChallenge {
  if (!environment.jwtAccessSecret) {
    throw new HttpError(503, 'Authentication is not configured yet.')
  }

  let verified: string | jwt.JwtPayload
  try {
    verified = jwt.verify(challengeToken, environment.jwtAccessSecret)
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      throw new HttpError(401, 'Your sign-in challenge has expired. Please sign in again.')
    }
    if (error instanceof jwt.JsonWebTokenError) {
      throw new HttpError(401, 'Your sign-in challenge is invalid. Please sign in again.')
    }
    throw error
  }

  if (
    typeof verified === 'string' ||
    typeof verified.sub !== 'string' ||
    typeof verified.jti !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(verified.jti) ||
    verified.tokenType !== 'mfa-challenge' ||
    typeof verified.authVersion !== 'number' ||
    typeof verified.persistent !== 'boolean'
  ) {
    throw new HttpError(401, 'Your sign-in challenge is invalid. Please sign in again.')
  }
  return {
    ...verified,
    sub: verified.sub,
    jti: verified.jti,
    authVersion: verified.authVersion,
    persistent: verified.persistent,
  }
}

function hashEmailMfaCode(secret: string, challengeId: string, code: string): string {
  return createHmac('sha256', secret)
    .update(`securevault-email-mfa:${challengeId}:${code}`)
    .digest('hex')
}

function emailMfaCodeMatches(
  secret: string,
  challengeId: string,
  code: string,
  storedHash: string,
): boolean {
  if (!/^[a-f0-9]{64}$/i.test(storedHash)) return false
  const expected = Buffer.from(hashEmailMfaCode(secret, challengeId, code), 'hex')
  const actual = Buffer.from(storedHash, 'hex')
  return timingSafeEqual(expected, actual)
}

function getEmailMfaSmtpConfig(environment: EnvironmentConfig) {
  const { smtpHost, smtpPort, smtpUser, smtpPassword, smtpFrom } = environment
  if (!smtpHost || !smtpPort || !smtpUser || !smtpPassword || !smtpFrom) {
    throw new HttpError(503, 'Email verification is not configured. Please contact support.')
  }
  return { host: smtpHost, port: smtpPort, user: smtpUser, password: smtpPassword, from: smtpFrom }
}

type EmailMfaSmtpOptions = {
  host: string
  port: number
  secure: boolean
  requireTLS: boolean
  auth: { user: string; pass: string }
}

type EmailMfaMail = {
  from: string
  to: string
  subject: string
  text: string
  html: string
}

type EmailMfaMailInfo = {
  accepted: Array<string | { address: string }>
}

export type EmailTransportFactory = (options: EmailMfaSmtpOptions) => {
  sendMail(message: EmailMfaMail): Promise<EmailMfaMailInfo>
  close(): void
}

export type EmailMfaTransportFactory = EmailTransportFactory

const createSmtpTransport: EmailTransportFactory = (options) => {
  const transport = nodemailer.createTransport(options)
  return {
    async sendMail(message) {
      const info = await transport.sendMail(message)
      return { accepted: info.accepted }
    },
    close() {
      transport.close()
    },
  }
}

function wasEmailAccepted(info: EmailMfaMailInfo, email: string): boolean {
  return info.accepted.some((recipient) =>
    (typeof recipient === 'string' ? recipient : recipient.address).toLowerCase() === email.toLowerCase(),
  )
}

function getEmailVerificationUrl(environment: EnvironmentConfig, token: string): string {
  const url = new URL('/verify-email', environment.frontendUrl ?? environment.corsOrigin)
  url.searchParams.set('token', token)
  return url.toString()
}

export async function requestEmailVerification(
  dataSource: DataSource,
  environment: EnvironmentConfig,
  email: string,
  transportFactory: EmailTransportFactory = createSmtpTransport,
): Promise<{ sent: boolean; sentAt: Date | null }> {
  const smtp = getEmailMfaSmtpConfig(environment)
  const normalizedEmail = email.trim().toLowerCase()
  const token = randomBytes(32).toString('hex')
  const tokenHash = createHash('sha256').update(token).digest('hex')
  const url = getEmailVerificationUrl(environment, token)
  const transport = transportFactory({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.port === 465,
    requireTLS: smtp.port !== 465,
    auth: { user: smtp.user, pass: smtp.password },
  })

  try {
    return await dataSource.transaction(async (manager) => {
      const users = manager.getRepository(User)
      const user = await users.findOne({
        where: { email: normalizedEmail },
        lock: { mode: 'pessimistic_write' },
      })
      if (!user || user.emailVerifiedAt) {
        return { sent: false, sentAt: null }
      }

      const verificationTokens = manager.getRepository(EmailVerificationToken)
      const previousToken = await verificationTokens.findOne({
        where: { userId: user.id, usedAt: IsNull() },
        order: { createdAt: 'DESC' },
        lock: { mode: 'pessimistic_write' },
      })
      const now = new Date()
      if (previousToken && now.getTime() - previousToken.sentAt.getTime() < emailMfaResendDelayMs) {
        return { sent: false, sentAt: previousToken.sentAt }
      }

      let deliveryInfo: EmailMfaMailInfo
      try {
        deliveryInfo = await transport.sendMail({
          from: smtp.from,
          to: user.email,
          subject: 'Verify your SecureVault email address',
          text: `Verify your email address within 24 hours by opening this link:\n\n${url}\n\nIf you did not create this SecureVault account, you can ignore this message.`,
          html: `<p>Verify your email address within 24 hours:</p><p><a href="${url}">Verify email address</a></p><p>If you did not create this SecureVault account, you can ignore this message.</p>`,
        })
      } catch (error) {
        logger.error(
          {
            event: 'email_verification.delivery_failed',
            errorType: error instanceof Error ? error.name : 'UnknownError',
          },
          'Email verification link could not be delivered',
        )
        throw new HttpError(503, 'The verification email could not be sent. Please try again later.')
      }
      if (!wasEmailAccepted(deliveryInfo, user.email)) {
        logger.error(
          { event: 'email_verification.delivery_failed', errorType: 'RecipientNotAccepted' },
          'Email verification link could not be delivered',
        )
        throw new HttpError(503, 'The verification email could not be sent. Please try again later.')
      }

      const sentAt = new Date()
      if (previousToken) {
        await verificationTokens.update(
          { userId: user.id, usedAt: IsNull() },
          { usedAt: sentAt },
        )
      }
      await verificationTokens.save(verificationTokens.create({
        userId: user.id,
        tokenHash,
        expiresAt: new Date(sentAt.getTime() + emailVerificationLifetimeMs),
        sentAt,
        usedAt: null,
      }))
      return { sent: true, sentAt }
    })
  } finally {
    transport.close()
  }
}

export async function verifyEmailAddress(dataSource: DataSource, token: string): Promise<void> {
  if (!/^[a-f0-9]{64}$/i.test(token)) {
    throw new HttpError(400, 'This email verification link is invalid or expired.')
  }

  const tokenHash = createHash('sha256').update(token).digest('hex')
  await dataSource.transaction(async (manager) => {
    const verificationTokens = manager.getRepository(EmailVerificationToken)
    const tokenRecord = await verificationTokens.findOneBy({ tokenHash })
    if (!tokenRecord) {
      throw new HttpError(400, 'This email verification link is invalid or expired.')
    }

    const users = manager.getRepository(User)
    const user = await users.findOne({
      where: { id: tokenRecord.userId },
      lock: { mode: 'pessimistic_write' },
    })
    const lockedToken = await verificationTokens.findOne({
      where: { id: tokenRecord.id, userId: tokenRecord.userId },
      lock: { mode: 'pessimistic_write' },
    })
    const now = new Date()
    if (
      !user ||
      user.emailVerifiedAt ||
      !lockedToken ||
      lockedToken.usedAt ||
      lockedToken.expiresAt <= now
    ) {
      throw new HttpError(400, 'This email verification link is invalid or expired.')
    }

    user.emailVerifiedAt = now
    lockedToken.usedAt = now
    await users.save(user)
    await verificationTokens.save(lockedToken)
  })
}

export async function requestEmailMfaCode(
  dataSource: DataSource,
  environment: EnvironmentConfig,
  challengeToken: string,
  transportFactory: EmailMfaTransportFactory = createSmtpTransport,
): Promise<void> {
  const payload = verifyEmailMfaChallenge(environment, challengeToken)
  const smtp = getEmailMfaSmtpConfig(environment)
  const secret = environment.jwtAccessSecret
  if (!secret) {
    throw new HttpError(503, 'Authentication is not configured yet.')
  }
  let code = randomInt(0, 1_000_000).toString().padStart(6, '0')
  const transport = transportFactory({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.port === 465,
    requireTLS: smtp.port !== 465,
    auth: { user: smtp.user, pass: smtp.password },
  })
  try {
    await dataSource.transaction(async (manager) => {
      const user = await manager.getRepository(User).findOne({
        where: { id: payload.sub },
        lock: { mode: 'pessimistic_write' },
      })
      if (
        !user ||
        user.authVersion !== payload.authVersion ||
        (user.loginLockedUntil !== null && user.loginLockedUntil > new Date())
      ) {
        throw new HttpError(401, 'Your sign-in challenge is invalid. Please sign in again.')
      }

      const challenges = manager.getRepository(EmailMfaChallenge)
      const existing = await challenges.findOne({
        where: { challengeId: payload.jti, userId: user.id },
        lock: { mode: 'pessimistic_write' },
      })
      const now = new Date()
      if (existing) {
        if (existing.consumedAt || existing.expiresAt <= now || existing.attempts >= maximumEmailMfaAttempts) {
          throw new HttpError(401, 'Your sign-in challenge is invalid. Please sign in again.')
        }
        if (now.getTime() - existing.sentAt.getTime() < emailMfaResendDelayMs) {
          throw new HttpError(429, 'Please wait before requesting another email code.')
        }
        if (existing.sendCount >= maximumEmailMfaSends) {
          throw new HttpError(429, 'No more email codes can be sent for this sign-in. Please sign in again.')
        }
        while (hashEmailMfaCode(secret, payload.jti, code) === existing.codeHash) {
          code = randomInt(0, 1_000_000).toString().padStart(6, '0')
        }
      }

      let deliveryInfo: EmailMfaMailInfo
      try {
        deliveryInfo = await transport.sendMail({
          from: smtp.from,
          to: user.email,
          subject: 'Your SecureVault sign-in code',
          text: `Your SecureVault sign-in code is ${code}. It expires in five minutes. If you did not request this code, you can ignore this message.`,
          html: `<p>Your SecureVault sign-in code is:</p><p><strong>${code}</strong></p><p>It expires in five minutes. If you did not request this code, you can ignore this message.</p>`,
        })
      } catch (error) {
        logger.error(
          {
            event: 'mfa_email.delivery_failed',
            errorType: error instanceof Error ? error.name : 'UnknownError',
          },
          'Email MFA code could not be delivered',
        )
        throw new HttpError(503, 'The verification email could not be sent. Please try again later.')
      }
      if (!wasEmailAccepted(deliveryInfo, user.email)) {
        logger.error(
          { event: 'mfa_email.delivery_failed', errorType: 'RecipientNotAccepted' },
          'Email MFA code could not be delivered',
        )
        throw new HttpError(503, 'The verification email could not be sent. Please try again later.')
      }

      const sentAt = new Date()
      await challenges.save(existing
        ? Object.assign(existing, {
            codeHash: hashEmailMfaCode(secret, payload.jti, code),
            expiresAt: new Date(sentAt.getTime() + emailMfaCodeLifetimeMs),
            sentAt,
            sendCount: existing.sendCount + 1,
            attempts: 0,
            consumedAt: null,
          })
        : challenges.create({
            challengeId: payload.jti,
            userId: user.id,
            codeHash: hashEmailMfaCode(secret, payload.jti, code),
            expiresAt: new Date(sentAt.getTime() + emailMfaCodeLifetimeMs),
            sentAt,
            sendCount: 1,
            attempts: 0,
            consumedAt: null,
          }))
    })
  } finally {
    transport.close()
  }
}

export async function completeEmailMfaLogin(
  dataSource: DataSource,
  environment: EnvironmentConfig,
  challengeToken: string,
  code: string,
  context?: SessionContext,
) {
  if (!environment.jwtAccessSecret || !environment.jwtRefreshSecret) {
    throw new HttpError(503, 'Authentication is not configured yet.')
  }
  const secret = environment.jwtAccessSecret
  const payload = verifyEmailMfaChallenge(environment, challengeToken)
  const result = await dataSource.transaction(async (manager) => {
    const user = await manager.getRepository(User).findOne({
      where: { id: payload.sub },
      lock: { mode: 'pessimistic_write' },
    })
    const challenge = await manager.getRepository(EmailMfaChallenge).findOne({
      where: { challengeId: payload.jti, userId: payload.sub },
      lock: { mode: 'pessimistic_write' },
    })
    const now = new Date()
    if (
      !user ||
      user.authVersion !== payload.authVersion ||
      (user.loginLockedUntil !== null && user.loginLockedUntil > now) ||
      !challenge ||
      challenge.consumedAt
    ) {
      return { authenticated: false as const }
    }
    if (challenge.expiresAt <= now) {
      return { authenticated: false as const, failure: 'expired' as const }
    }
    if (challenge.attempts >= maximumEmailMfaAttempts) {
      return { authenticated: false as const, failure: 'attempts' as const }
    }

    if (!emailMfaCodeMatches(secret, payload.jti, code, challenge.codeHash)) {
      challenge.attempts += 1
      user.failedLoginAttempts += 1
      if (user.failedLoginAttempts >= maximumFailedLogins) {
        user.loginLockedUntil = new Date(now.getTime() + loginLockoutMs)
      }
      await manager.getRepository(EmailMfaChallenge).save(challenge)
      await manager.getRepository(User).save(user)
      return { authenticated: false as const }
    }

    challenge.consumedAt = now
    user.failedLoginAttempts = 0
    user.loginLockedUntil = null
    await manager.getRepository(EmailMfaChallenge).save(challenge)
    await manager.getRepository(User).save(user)
    return { authenticated: true as const, user }
  })

  if (!result.authenticated) {
    if (result.failure === 'expired') {
      throw new HttpError(401, 'Your email verification code has expired. Request a new code to continue.')
    }
    if (result.failure === 'attempts') {
      throw new HttpError(401, 'Too many incorrect email codes. Start sign-in again to continue.')
    }
    throw new HttpError(401, 'The email verification code is invalid. Please try again.')
  }
  return createSession(dataSource, environment, result.user, payload.persistent, context)
}

export async function refreshUserSession(
  dataSource: DataSource,
  environment: EnvironmentConfig,
  refreshToken: string,
) {
  if (!environment.jwtAccessSecret || !environment.jwtRefreshSecret) {
    throw new HttpError(503, 'Authentication is not configured yet.')
  }

  let payload: jwt.JwtPayload
  try {
    const verified = jwt.verify(refreshToken, environment.jwtRefreshSecret)
    if (typeof verified === 'string') {
      throw new Error('Invalid refresh token payload')
    }
    payload = verified
  } catch {
    throw new HttpError(401, 'Your session has expired. Please sign in again.')
  }

  if (
    typeof payload.sub !== 'string' ||
    (payload.role !== 'USER' && payload.role !== 'ADMIN') ||
    payload.tokenType !== 'refresh' ||
    typeof payload.persistent !== 'boolean' ||
    typeof payload.authVersion !== 'number' ||
    (payload.sid !== undefined && (
      typeof payload.sid !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.sid)
    ))
  ) {
    throw new HttpError(401, 'Your session is invalid. Please sign in again.')
  }

  const now = new Date()
  const refreshTokens = dataSource.getRepository(RefreshToken)
  const currentToken = await refreshTokens.findOneBy({
    tokenHash: hashRefreshToken(refreshToken),
    revokedAt: IsNull(),
  })
  if (
    !currentToken ||
    currentToken.expiresAt <= now ||
    currentToken.persistent !== payload.persistent ||
    (payload.sid !== undefined && currentToken.sessionId !== payload.sid)
  ) {
    throw new HttpError(401, 'Your session has expired. Please sign in again.')
  }

  const user = await dataSource.getRepository(User).findOneBy({ id: currentToken.userId })
  if (
    !user ||
    user.id !== payload.sub ||
    user.role !== payload.role ||
    user.authVersion !== payload.authVersion
  ) {
    throw new HttpError(401, 'Your session is invalid. Please sign in again.')
  }

  const remainingLifetimeSeconds = Math.floor((currentToken.expiresAt.getTime() - now.getTime()) / 1000)
  if (remainingLifetimeSeconds <= 0) {
    throw new HttpError(401, 'Your session has expired. Please sign in again.')
  }

  const sessionId = currentToken.sessionId ?? currentToken.id
  const nextRefreshToken = jwt.sign(
    {
      role: user.role,
      tokenType: 'refresh',
      persistent: currentToken.persistent,
      authVersion: user.authVersion,
      sid: sessionId,
    },
    environment.jwtRefreshSecret,
    {
      subject: user.id,
      jwtid: randomBytes(16).toString('hex'),
      expiresIn: remainingLifetimeSeconds,
    },
  )
  const accessToken = jwt.sign(
    { role: user.role, tokenType: 'access', authVersion: user.authVersion, sid: sessionId },
    environment.jwtAccessSecret,
    { subject: user.id, expiresIn: accessTokenLifetime },
  )

  await dataSource.transaction(async (manager) => {
    const result = await manager.getRepository(RefreshToken).update(
      { id: currentToken.id, revokedAt: IsNull() },
      { revokedAt: now, revokedReason: 'ROTATED' },
    )
    if (result.affected !== 1) {
      throw new HttpError(401, 'Your session has already been refreshed. Please sign in again.')
    }
    await manager.getRepository(RefreshToken).save(
      manager.getRepository(RefreshToken).create({
        userId: user.id,
        tokenHash: hashRefreshToken(nextRefreshToken),
        expiresAt: currentToken.expiresAt,
        revokedAt: null,
        persistent: currentToken.persistent,
        sessionId,
        ipAddress: currentToken.ipAddress,
        userAgent: currentToken.userAgent,
        deviceName: currentToken.deviceName,
        browserName: currentToken.browserName,
        lastActivityAt: now,
        revokedReason: null,
      }),
    )
  })

  return {
    user: {
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      role: user.role,
      profession: user.profession,
      identityVerificationStatus: user.identityVerificationStatus,
    },
    accessToken,
    refreshToken: nextRefreshToken,
    refreshExpiresAt: currentToken.expiresAt,
    persistent: currentToken.persistent,
    sessionId,
  }
}

export async function revokeRefreshToken(
  dataSource: DataSource,
  refreshToken: string | undefined,
): Promise<string | undefined> {
  if (!refreshToken) {
    return undefined
  }
  const refreshTokens = dataSource.getRepository(RefreshToken)
  const token = await refreshTokens.findOneBy({ tokenHash: hashRefreshToken(refreshToken) })
  if (!token || token.revokedAt) {
    return undefined
  }
  const now = new Date()
  return dataSource.transaction(async (manager) => {
    const result = token.sessionId
      ? await manager.getRepository(RefreshToken).update(
        { userId: token.userId, sessionId: token.sessionId, revokedAt: IsNull() },
        { revokedAt: now, revokedReason: 'LOGOUT' },
      )
      : await manager.getRepository(RefreshToken).update(
        { id: token.id, revokedAt: IsNull() },
        { revokedAt: now, revokedReason: 'LOGOUT' },
      )
    if (!result.affected) {
      return undefined
    }
    return token.userId
  })
}
