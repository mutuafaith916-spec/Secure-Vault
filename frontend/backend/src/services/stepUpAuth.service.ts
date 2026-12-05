import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto'
import type { DataSource, EntityManager } from 'typeorm'
import { IsNull } from 'typeorm'
import jwt from 'jsonwebtoken'
import nodemailer from 'nodemailer'
import type { EnvironmentConfig } from '../config/environment.js'
import { StepUpChallenge } from '../entities/StepUpChallenge.js'
import { User } from '../entities/User.js'
import { HttpError } from '../types/http.js'

export const stepUpActions = [
  'REVOKE_SESSION',
  'REVOKE_OTHER_SESSIONS',
  'DOWNLOAD_CONFIDENTIAL',
  'DOWNLOAD_HIGHLY_CONFIDENTIAL',
  'FILE_SHARE',
  'UPDATE_IDENTITY',
  'REPORT_LOGIN',
  'RESTORE_FILE_VERSION',
  'PREVIEW_CONFIDENTIAL',
  'PREVIEW_HIGHLY_CONFIDENTIAL',
] as const

export type StepUpAction = typeof stepUpActions[number]

const challengeLifetimeMs = 5 * 60_000
const authorizationLifetimeMs = 3 * 60_000
const maximumAttempts = 5

function hashCode(secret: string, challengeId: string, code: string): string {
  return createHmac('sha256', secret)
    .update(`securevault-step-up:${challengeId}:${code}`)
    .digest('hex')
}

function matchesCode(secret: string, challengeId: string, code: string, savedHash: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(savedHash)) return false
  const expected = Buffer.from(hashCode(secret, challengeId, code), 'hex')
  const actual = Buffer.from(savedHash, 'hex')
  return timingSafeEqual(expected, actual)
}

function getEmailConfig(environment: EnvironmentConfig) {
  const { smtpHost, smtpPort, smtpUser, smtpPassword, smtpFrom } = environment
  if (!smtpHost || !smtpPort || !smtpUser || !smtpPassword || !smtpFrom) {
    throw new HttpError(503, 'Email verification is not configured. Please contact support.')
  }
  return { smtpHost, smtpPort, smtpUser, smtpPassword, smtpFrom }
}

export async function requestStepUpCode(
  dataSource: DataSource,
  environment: EnvironmentConfig,
  userId: string,
  action: StepUpAction,
  resourceId: string | null,
): Promise<string> {
  const secret = environment.jwtAccessSecret
  if (!secret) throw new HttpError(503, 'Authentication is not configured yet.')
  const smtp = getEmailConfig(environment)
  const user = await dataSource.getRepository(User).findOne({
    where: { id: userId },
    select: { id: true, email: true },
  })
  if (!user) throw new HttpError(401, 'Your session is invalid. Please sign in again.')

  const challengeId = randomUUID()
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
  const expiresAt = new Date(Date.now() + challengeLifetimeMs)
  const challengeToken = jwt.sign(
    { tokenType: 'step-up-challenge', action, resourceId },
    secret,
    { subject: userId, jwtid: challengeId, expiresIn: Math.floor(challengeLifetimeMs / 1000) },
  )
  await dataSource.getRepository(StepUpChallenge).save(
    dataSource.getRepository(StepUpChallenge).create({
      challengeId,
      userId,
      action,
      resourceId,
      codeHash: hashCode(secret, challengeId, code),
      expiresAt,
      sentAt: new Date(),
      attempts: 0,
      consumedAt: null,
      authorizationId: null,
      authorizationExpiresAt: null,
      authorizationUsedAt: null,
    }),
  )

  const transport = nodemailer.createTransport({
    host: smtp.smtpHost,
    port: smtp.smtpPort,
    secure: smtp.smtpPort === 465,
    requireTLS: smtp.smtpPort !== 465,
    auth: { user: smtp.smtpUser, pass: smtp.smtpPassword },
  })
  try {
    await transport.sendMail({
      from: smtp.smtpFrom,
      to: user.email,
      subject: 'SecureVault security verification code',
      text: `Your SecureVault verification code for ${action.replaceAll('_', ' ').toLowerCase()} is ${code}. It expires in 5 minutes. If you did not request this, do not share the code and secure your account.`,
    })
  } catch (error) {
    await dataSource.getRepository(StepUpChallenge).delete({ challengeId })
    throw error
  } finally {
    transport.close()
  }
  return challengeToken
}

interface ChallengePayload extends jwt.JwtPayload {
  sub: string
  jti: string
  action: StepUpAction
  resourceId: string | null
}

export async function verifyStepUpCode(
  dataSource: DataSource,
  environment: EnvironmentConfig,
  userId: string,
  challengeToken: string,
  code: string,
): Promise<string> {
  const secret = environment.jwtAccessSecret
  if (!secret) throw new HttpError(503, 'Authentication is not configured yet.')

  let payload: ChallengePayload
  try {
    const verified = jwt.verify(challengeToken, secret)
    if (
      typeof verified === 'string' ||
      typeof verified.sub !== 'string' ||
      typeof verified.jti !== 'string' ||
      !stepUpActions.includes(verified.action as StepUpAction) ||
      !(verified.resourceId === null || typeof verified.resourceId === 'string') ||
      verified.tokenType !== 'step-up-challenge'
    ) {
      throw new Error('Invalid step-up challenge')
    }
    payload = verified as ChallengePayload
  } catch {
    throw new HttpError(401, 'Your verification request has expired. Request a new code.')
  }
  if (payload.sub !== userId) throw new HttpError(401, 'Your verification request is invalid.')

  const challenge = await dataSource.getRepository(StepUpChallenge).findOneBy({
    challengeId: payload.jti,
    userId,
    action: payload.action,
    resourceId: payload.resourceId ?? IsNull(),
  })
  if (!challenge || challenge.consumedAt || challenge.expiresAt <= new Date()) {
    throw new HttpError(401, 'Your verification code has expired. Request a new code.')
  }
  if (challenge.attempts >= maximumAttempts) {
    throw new HttpError(429, 'Too many incorrect verification codes. Request a new code.')
  }
  if (!/^\d{6}$/.test(code) || !matchesCode(secret, challenge.challengeId, code, challenge.codeHash)) {
    challenge.attempts += 1
    await dataSource.getRepository(StepUpChallenge).save(challenge)
    throw new HttpError(401, 'The verification code is incorrect.')
  }

  const authorizationId = randomUUID()
  const authorizationExpiresAt = new Date(Date.now() + authorizationLifetimeMs)
  challenge.consumedAt = new Date()
  challenge.authorizationId = authorizationId
  challenge.authorizationExpiresAt = authorizationExpiresAt
  await dataSource.getRepository(StepUpChallenge).save(challenge)
  return jwt.sign(
    { tokenType: 'step-up-authorization', action: payload.action, resourceId: payload.resourceId },
    secret,
    {
      subject: userId,
      jwtid: authorizationId,
      expiresIn: Math.floor(authorizationLifetimeMs / 1000),
    },
  )
}

export async function consumeStepUpAuthorization(
  manager: EntityManager,
  environment: EnvironmentConfig,
  userId: string,
  token: string | undefined,
  action: StepUpAction,
  resourceId: string | null,
): Promise<void> {
  const secret = environment.jwtAccessSecret
  if (!secret || !token) {
    throw new HttpError(428, 'Email verification is required to complete this security-sensitive action.')
  }

  let payload: jwt.JwtPayload
  try {
    const verified = jwt.verify(token, secret)
    if (typeof verified === 'string') throw new Error('Invalid authorization token')
    payload = verified
  } catch {
    throw new HttpError(428, 'Email verification is required to complete this security-sensitive action.')
  }
  if (
    payload.sub !== userId ||
    payload.tokenType !== 'step-up-authorization' ||
    payload.action !== action ||
    (payload.resourceId ?? null) !== resourceId ||
    typeof payload.jti !== 'string'
  ) {
    throw new HttpError(403, 'The verification code does not authorize this action.')
  }
  const challenge = await manager.getRepository(StepUpChallenge).findOne({
    where: { authorizationId: payload.jti, userId, action, resourceId: resourceId ?? IsNull() },
    lock: { mode: 'pessimistic_write' },
  })
  const now = new Date()
  if (
    !challenge ||
    !challenge.consumedAt ||
    challenge.authorizationUsedAt ||
    !challenge.authorizationExpiresAt ||
    challenge.authorizationExpiresAt <= now
  ) {
    throw new HttpError(403, 'This verification code has expired or has already been used.')
  }
  challenge.authorizationUsedAt = now
  await manager.getRepository(StepUpChallenge).save(challenge)
}
