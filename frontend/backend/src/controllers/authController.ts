import type { RequestHandler } from 'express'
import type { DataSource } from 'typeorm'
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js'
import type { EnvironmentConfig } from '../config/environment.js'
import { AuditAction } from '../entities/AuditLog.js'
import { User } from '../entities/User.js'
import {
  normalizeIdentityProfile,
  protectIdentityNumber,
} from '../services/identityProfile.service.js'
import {
  hashUserPassword,
  loginUser,
  completeEmailMfaLogin,
  requestEmailVerification,
  requestEmailMfaCode,
  verifyEmailAddress,
  refreshUserSession,
  revokeRefreshToken,
} from '../services/auth.service.js'
import {
  clearSessionCookies,
  getRequestCookie,
  refreshCookieName,
  setSessionCookies,
} from '../utils/authCookies.js'
import {
  requestPasswordReset,
  resetUserPassword,
} from '../services/passwordReset.service.js'
import { writeAuditLog } from '../services/auditLog.service.js'
import { HttpError } from '../types/http.js'
import { getSessionContext } from '../utils/sessionContext.js'
import { notifyForNewLogin } from '../services/loginNotification.service.js'

function parseRegistrationBody(body: unknown): {
  fullName: string
  email: string
  password: string
  identityProfile: ReturnType<typeof normalizeIdentityProfile>
} {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'Please provide your name, email address, and password.')
  }

  const { fullName, email, password } = body as Record<string, unknown>
  if (typeof fullName !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
    throw new HttpError(400, 'Please provide your name, email address, and password.')
  }

  const normalizedName = fullName.trim()
  const normalizedEmail = email.trim().toLowerCase()
  if (!normalizedName || normalizedName.length > 160) {
    throw new HttpError(400, 'Your name must be between 1 and 160 characters.')
  }
  if (
    normalizedEmail.length > 320 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
  ) {
    throw new HttpError(400, 'Please enter a valid email address.')
  }
  if (password.length < 8 || password.length > 128) {
    throw new HttpError(400, 'Your password must be between 8 and 128 characters.')
  }

  const identityProfile = normalizeIdentityProfile(body as Record<string, unknown>)
  return { fullName: normalizedName, email: normalizedEmail, password, identityProfile }
}

function isUniqueConstraintViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('driverError' in error)) {
    return false
  }
  const { driverError } = error
  return (
    typeof driverError === 'object' &&
    driverError !== null &&
    'code' in driverError &&
    driverError.code === '23505'
  )
}

export function createRegisterController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const { fullName, email, password, identityProfile } = parseRegistrationBody(request.body)
    const protectedIdentity = protectIdentityNumber(
      identityProfile.identityNumber,
      identityProfile.identityCountry,
      identityProfile.identityDocumentType,
      environment,
    )
    try {
      const user = await dataSource.transaction(async (manager) => {
        const users = manager.getRepository(User)
        if (await users.existsBy({ email })) {
          throw new HttpError(409, 'An account with this email already exists. Try logging in instead.')
        }
        const savedUser = await users.save(users.create({
          fullName,
          email,
          passwordHash: await hashUserPassword(password),
          profession: identityProfile.profession,
          professionOther: identityProfile.professionOther,
          organization: identityProfile.organization,
          identityDocumentType: identityProfile.identityDocumentType,
          identityCountry: identityProfile.identityCountry,
          identityNumberCiphertext: protectedIdentity.identityNumberCiphertext,
          identityNumberIv: protectedIdentity.identityNumberIv,
          identityNumberAuthTag: protectedIdentity.identityNumberAuthTag,
          identityNumberDigest: protectedIdentity.identityNumberDigest,
          identityConsentAt: new Date(),
        }))
        await writeAuditLog(manager, request, AuditAction.REGISTER, savedUser.id)
        return savedUser
      })

      let verification: Awaited<ReturnType<typeof requestEmailVerification>>
      try {
        verification = await requestEmailVerification(dataSource, environment, user.email)
      } catch (error) {
        if (!(error instanceof HttpError) || error.statusCode !== 503) {
          throw error
        }
        response.status(503).json({
          success: false,
          accountCreated: true,
          message: `${error.message} Your account was created; use resend verification to try again.`,
        })
        return
      }

      response.status(201).json({
        success: true,
        message: 'Your account was created. Check your email for a verification link before signing in.',
        verificationSentAt: verification.sentAt?.toISOString(),
        user: {
          id: user.id,
          fullName: user.fullName,
          email: user.email,
        },
      })
    } catch (error) {
      if (isUniqueConstraintViolation(error)) {
        const constraint = typeof error === 'object' && error !== null && 'driverError' in error &&
          typeof error.driverError === 'object' && error.driverError !== null &&
          'constraint' in error.driverError
          ? error.driverError.constraint
          : undefined
        if (constraint === 'UQ_users_identity_number_digest') {
          throw new HttpError(409, 'An account could not be created with those identification details.')
        }
        throw new HttpError(409, 'An account with this email already exists. Try logging in instead.')
      }
      throw error
    }
  }
}

export function createVerifyEmailController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const body = request.body as Record<string, unknown> | null
    if (!body || typeof body.token !== 'string' || body.token.length > 128) {
      throw new HttpError(400, 'This email verification link is invalid or expired.')
    }

    await verifyEmailAddress(dataSource, body.token)
    response.status(200).json({
      success: true,
      message: 'Your email address is verified. You can now sign in.',
    })
  }
}

export function createResendEmailVerificationController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const body = request.body as Record<string, unknown> | null
    if (
      !body ||
      typeof body.email !== 'string' ||
      body.email.length > 320 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email.trim())
    ) {
      throw new HttpError(400, 'Please enter a valid email address.')
    }

    await requestEmailVerification(dataSource, environment, body.email)
    response.status(202).json({
      success: true,
      message: 'If this account needs verification, a link will be sent when the resend cooldown allows.',
    })
  }
}

export function createLoginController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    if (typeof request.body !== 'object' || request.body === null) {
      throw new HttpError(400, 'Please provide your email address and password.')
    }

    const { email, password, rememberMe } = request.body as Record<string, unknown>
    if (
      typeof email !== 'string' ||
      email.length > 320 ||
      typeof password !== 'string' ||
      password.length > 128 ||
      !email.trim() ||
      !password ||
      (rememberMe !== undefined && typeof rememberMe !== 'boolean')
    ) {
      throw new HttpError(400, 'Please provide your email address and password.')
    }

    let result: Awaited<ReturnType<typeof loginUser>>
    try {
      result = await loginUser(
        dataSource,
        environment,
        email,
        password,
        rememberMe === true,
      )
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 401) {
        await dataSource.transaction((manager) =>
          writeAuditLog(
            manager,
            request,
            AuditAction.LOGIN_FAILED,
            null,
            null,
            environment,
            { authenticationFactor: 'PASSWORD' },
          ),
        )
      }
      throw error
    }
    try {
      await requestEmailMfaCode(dataSource, environment, result.challengeToken)
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 401) {
        await dataSource.transaction((manager) =>
          writeAuditLog(
            manager,
            request,
            AuditAction.LOGIN_FAILED,
            null,
            null,
            environment,
            { authenticationFactor: 'MFA_EMAIL' },
          ),
        )
      }
      throw error
    }
    response.status(200).json({
      success: true,
      message: 'A verification code has been sent to the email address on your account.',
      mfaRequired: true,
      challengeToken: result.challengeToken,
    })
  }
}

export function createEmailMfaRequestController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const body = request.body as Record<string, unknown> | null
    if (!body || typeof body.challengeToken !== 'string' || body.challengeToken.length > 4096) {
      throw new HttpError(400, 'Your sign-in challenge is invalid. Please sign in again.')
    }

    try {
      await requestEmailMfaCode(dataSource, environment, body.challengeToken)
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 401) {
        await dataSource.transaction((manager) =>
          writeAuditLog(
            manager,
            request,
            AuditAction.LOGIN_FAILED,
            null,
            null,
            environment,
            { authenticationFactor: 'MFA_EMAIL' },
          ),
        )
      }
      throw error
    }
    response.status(200).json({
      success: true,
      message: 'A verification code has been sent to the email address on your account.',
    })
  }
}

export function createEmailMfaVerifyController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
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

    let result: Awaited<ReturnType<typeof completeEmailMfaLogin>>
    try {
      result = await completeEmailMfaLogin(
        dataSource,
        environment,
        body.challengeToken,
        body.code,
        getSessionContext(request),
      )
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 401) {
        await dataSource.transaction((manager) =>
          writeAuditLog(
            manager,
            request,
            AuditAction.LOGIN_FAILED,
            null,
            null,
            environment,
            { authenticationFactor: 'MFA_EMAIL' },
          ),
        )
      }
      throw error
    }
    const loginContext = getSessionContext(request)
    await notifyForNewLogin(
      dataSource,
      environment,
      result.user.id,
      result.user.email,
      loginContext.ipAddress,
      loginContext.userAgent,
    )
    await dataSource.transaction((manager) =>
      writeAuditLog(manager, request, AuditAction.LOGIN, result.user.id, null, environment, {
        sessionId: result.sessionId,
      }),
    )
    setSessionCookies(
      response,
      result.accessToken,
      result.refreshToken,
      environment.nodeEnv === 'production',
      result.persistent,
      result.refreshExpiresAt,
    )
    response.status(200).json({
      success: true,
      message: 'You have signed in successfully.',
      user: result.user,
    })
  }
}

export function createRefreshSessionController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const refreshToken = getRequestCookie(request, refreshCookieName)
    if (!refreshToken) {
      throw new HttpError(401, 'Your session has expired. Please sign in again.')
    }
    const result = await refreshUserSession(dataSource, environment, refreshToken)
    setSessionCookies(
      response,
      result.accessToken,
      result.refreshToken,
      environment.nodeEnv === 'production',
      result.persistent,
      result.refreshExpiresAt,
    )
    response.status(200).json({ success: true, user: result.user })
  }
}

export function createLogoutController(dataSource: DataSource, environment: EnvironmentConfig): RequestHandler {
  return async (request, response) => {
    const refreshToken = getRequestCookie(request, refreshCookieName)
    const userId = await revokeRefreshToken(dataSource, refreshToken)
    if (userId) {
      await dataSource.transaction((manager) =>
        writeAuditLog(manager, request, AuditAction.LOGOUT, userId),
      )
    }
    clearSessionCookies(response, environment.nodeEnv === 'production')
    response.status(200).json({ success: true, message: 'You have signed out successfully.' })
  }
}

export function createCurrentSessionController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const userId = (request as AuthenticatedRequest).user?.id
    if (!userId) {
      throw new HttpError(401, 'Please log in to continue.')
    }
    const user = await dataSource.getRepository(User).findOne({
      where: { id: userId },
      select: {
        id: true,
        fullName: true,
        email: true,
        role: true,
        profession: true,
        professionOther: true,
        organization: true,
        identityVerificationStatus: true,
        identityReviewedAt: true,
      },
    })
    if (!user) {
      throw new HttpError(401, 'Your session is invalid. Please sign in again.')
    }
    response.status(200).json({
      success: true,
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        profession: user.profession,
        professionOther: user.professionOther,
        organization: user.organization,
        identityVerificationStatus: user.identityVerificationStatus,
        identityReviewedAt: user.identityReviewedAt,
      },
    })
  }
}

export function createForgotPasswordController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const email = typeof request.body === 'object' && request.body !== null
      ? (request.body as Record<string, unknown>).email
      : undefined
    if (
      typeof email !== 'string' ||
      email.length > 320 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
    ) {
      throw new HttpError(400, 'Please enter a valid email address.')
    }

    await requestPasswordReset(dataSource, environment, email)
    response.status(202).json({
      success: true,
      message: 'If an account exists for that email, a password reset link will be sent shortly.',
    })
  }
}

export function createResetPasswordController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const body = request.body as Record<string, unknown> | null
    const token = body?.token
    const password = body?.password
    if (typeof token !== 'string' || typeof password !== 'string') {
      throw new HttpError(400, 'A valid reset link and new password are required.')
    }
    if (password.length < 8 || password.length > 128) {
      throw new HttpError(400, 'Your password must be between 8 and 128 characters.')
    }

    await resetUserPassword(dataSource, token, password, request)
    response.status(200).json({
      success: true,
      message: 'Your password has been reset. Please sign in with your new password.',
    })
  }
}
