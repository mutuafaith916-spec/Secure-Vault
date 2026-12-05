import { createHash } from 'node:crypto'
import type { Request, RequestHandler } from 'express'
import type { DataSource } from 'typeorm'
import { IsNull, MoreThan } from 'typeorm'
import type { EnvironmentConfig } from '../config/environment.js'
import { AuditAction, AuditLog } from '../entities/AuditLog.js'
import { RefreshToken } from '../entities/RefreshToken.js'
import { User } from '../entities/User.js'
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js'
import { requestPasswordReset } from '../services/passwordReset.service.js'
import { writeAuditLog } from '../services/auditLog.service.js'
import {
  consumeStepUpAuthorization,
  requestStepUpCode,
  stepUpActions,
  verifyStepUpCode,
  type StepUpAction,
} from '../services/stepUpAuth.service.js'
import { HttpError } from '../types/http.js'
import { clearSessionCookies, getRequestCookie, refreshCookieName } from '../utils/authCookies.js'

function getAuthenticated(request: Request) {
  const user = (request as AuthenticatedRequest).user
  if (!user) throw new HttpError(401, 'Please sign in to continue.')
  return user
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export function createRequestStepUpController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const user = getAuthenticated(request)
    const body = request.body as Record<string, unknown> | null
    if (
      !body ||
      typeof body.action !== 'string' ||
      !stepUpActions.includes(body.action as StepUpAction) ||
      !(body.resourceId === undefined || body.resourceId === null || (
        typeof body.resourceId === 'string' && body.resourceId.length <= 128
      ))
    ) {
      throw new HttpError(400, 'A supported security action is required.')
    }
    const challengeToken = await requestStepUpCode(
      dataSource,
      environment,
      user.id,
      body.action as StepUpAction,
      typeof body.resourceId === 'string' ? body.resourceId : null,
    )
    response.status(200).json({
      success: true,
      challengeToken,
      message: 'A verification code has been sent to your account email.',
    })
  }
}

export function createVerifyStepUpController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const user = getAuthenticated(request)
    const body = request.body as Record<string, unknown> | null
    if (
      !body ||
      typeof body.challengeToken !== 'string' ||
      body.challengeToken.length > 4096 ||
      typeof body.code !== 'string' ||
      !/^\d{6}$/.test(body.code)
    ) {
      throw new HttpError(400, 'Enter the six-digit code sent to your email address.')
    }
    const authorizationToken = await verifyStepUpCode(
      dataSource,
      environment,
      user.id,
      body.challengeToken,
      body.code,
    )
    response.status(200).json({
      success: true,
      authorizationToken,
      message: 'Verification succeeded. Complete the requested action now.',
    })
  }
}

export function createListSessionsController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const user = getAuthenticated(request)
    const now = new Date()
    const sessions = await dataSource.getRepository(RefreshToken).find({
      where: { userId: user.id, revokedAt: IsNull(), expiresAt: MoreThan(now) },
      order: { lastActivityAt: 'DESC', createdAt: 'DESC' },
    })
    const activeSessions = new Map<string, RefreshToken>()
    for (const session of sessions) {
      const id = session.sessionId ?? session.id
      if (!activeSessions.has(id)) activeSessions.set(id, session)
    }
    const currentRefreshToken = getRequestCookie(request, refreshCookieName)
    const currentTokenHash = currentRefreshToken ? hashToken(currentRefreshToken) : null
    const listed = [...activeSessions.entries()].map(([id, session]) => ({
      id,
      deviceName: session.deviceName,
      browserName: session.browserName,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      createdAt: session.createdAt,
      lastActivityAt: session.lastActivityAt ?? session.createdAt,
      expiresAt: session.expiresAt,
      persistent: session.persistent,
      current: user.sessionId ? id === user.sessionId : session.tokenHash === currentTokenHash,
    }))
    response.status(200).json({ success: true, sessions: listed })
  }
}

export function createRevokeSessionController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const user = getAuthenticated(request)
    const sessionId = request.params.sessionId
    const token = request.get('x-reauthentication-token')
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new HttpError(400, 'A valid session identifier is required.')
    }
    const currentSession = (request as AuthenticatedRequest).user?.sessionId === sessionId
    await dataSource.transaction(async (manager) => {
      const sessions = manager.getRepository(RefreshToken)
      const active = await sessions.findOne({
        where: [
          { userId: user.id, sessionId, revokedAt: IsNull(), expiresAt: MoreThan(new Date()) },
          { userId: user.id, id: sessionId, sessionId: IsNull(), revokedAt: IsNull(), expiresAt: MoreThan(new Date()) },
        ],
      })
      if (!active) throw new HttpError(404, 'The session could not be found.')
      await consumeStepUpAuthorization(
        manager,
        environment,
        user.id,
        token,
        'REVOKE_SESSION',
        sessionId,
      )
      await sessions.update(
        active.sessionId
          ? { userId: user.id, sessionId: active.sessionId, revokedAt: IsNull() }
          : { id: active.id, revokedAt: IsNull() },
        { revokedAt: new Date(), revokedReason: 'USER_REVOKED' },
      )
    })
    if (currentSession) clearSessionCookies(response, environment.nodeEnv === 'production')
    response.status(200).json({ success: true, message: 'The selected session was signed out.' })
  }
}

export function createRevokeOtherSessionsController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const user = getAuthenticated(request)
    await dataSource.transaction(async (manager) => {
      await consumeStepUpAuthorization(
        manager,
        environment,
        user.id,
        request.get('x-reauthentication-token'),
        'REVOKE_OTHER_SESSIONS',
        null,
      )
      const sessions = manager.getRepository(RefreshToken)
      const current = user.sessionId
      await sessions.createQueryBuilder()
        .update(RefreshToken)
        .set({ revokedAt: new Date(), revokedReason: 'USER_REVOKED' })
        .where('"user_id" = :userId', { userId: user.id })
        .andWhere('"revoked_at" IS NULL')
        .andWhere(current ? '"session_id" IS DISTINCT FROM :current' : '1 = 1', { current })
        .execute()
    })
    response.status(200).json({ success: true, message: 'All other sessions were signed out.' })
  }
}

export function createListLoginActivityController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const user = getAuthenticated(request)
    const logins = await dataSource.getRepository(AuditLog).find({
      where: { userId: user.id, action: AuditAction.LOGIN },
      order: { createdAt: 'DESC' },
      take: 50,
      select: { id: true, createdAt: true, ipAddress: true, userAgent: true, details: true },
    })
    response.status(200).json({
      success: true,
      loginActivity: logins.map((event) => ({
        id: event.id,
        createdAt: event.createdAt,
        ipAddress: event.ipAddress,
        userAgent: event.userAgent,
        current: Boolean(user.sessionId && event.details.sessionId === user.sessionId),
      })),
    })
  }
}

export function createReportLoginActivityController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const user = getAuthenticated(request)
    const eventId = request.params.eventId
    if (typeof eventId !== 'string' || !eventId) {
      throw new HttpError(400, 'A valid login activity identifier is required.')
    }
    const userRecord = await dataSource.getRepository(User).findOne({
      where: { id: user.id },
      select: { id: true, email: true },
    })
    const event = await dataSource.getRepository(AuditLog).findOneBy({
      id: eventId,
      userId: user.id,
      action: AuditAction.LOGIN,
    })
    if (!event || !userRecord) throw new HttpError(404, 'The login activity could not be found.')
    await dataSource.transaction(async (manager) => {
      await consumeStepUpAuthorization(
        manager,
        environment,
        user.id,
        request.get('x-reauthentication-token'),
        'REPORT_LOGIN',
        event.id,
      )
      await writeAuditLog(
        manager,
        request,
        AuditAction.LOGIN_ACTIVITY_REPORTED,
        user.id,
        null,
        environment,
        { reportedLoginId: event.id, reportedIpAddress: event.ipAddress },
      )
      await manager.getRepository(RefreshToken).update(
        { userId: user.id, revokedAt: IsNull() },
        { revokedAt: new Date(), revokedReason: 'LOGIN_REPORTED' },
      )
      await manager.getRepository(User).createQueryBuilder()
        .update(User)
        .set({ authVersion: () => '"auth_version" + 1' })
        .where('"id" = :userId', { userId: user.id })
        .execute()
    })
    await requestPasswordReset(dataSource, environment, userRecord.email)
    clearSessionCookies(response, environment.nodeEnv === 'production')
    response.status(200).json({
      success: true,
      message: 'All active sessions were signed out. A password reset email has been sent.',
    })
  }
}
