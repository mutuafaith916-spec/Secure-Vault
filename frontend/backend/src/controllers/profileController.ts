import type { RequestHandler } from 'express'
import type { DataSource, EntityManager } from 'typeorm'
import type { EnvironmentConfig } from '../config/environment.js'
import { AuditAction } from '../entities/AuditLog.js'
import { IdentityVerificationStatus, User } from '../entities/User.js'
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js'
import {
  normalizeIdentityProfile,
  profileResponse,
  protectIdentityNumber,
} from '../services/identityProfile.service.js'
import { writeAuditLog } from '../services/auditLog.service.js'
import { HttpError } from '../types/http.js'
import { consumeStepUpAuthorization } from '../services/stepUpAuth.service.js'

function getUserId(request: Parameters<RequestHandler>[0]): string {
  const userId = (request as AuthenticatedRequest).user?.id
  if (!userId) throw new HttpError(401, 'Please sign in to continue.')
  return userId
}

function profileQuery(manager: EntityManager, userId: string) {
  return manager.getRepository(User).createQueryBuilder('user')
    .addSelect([
      'user.identityNumberCiphertext',
      'user.identityNumberIv',
      'user.identityNumberAuthTag',
      'user.identityNumberDigest',
    ])
    .where('user.id = :userId', { userId })
}

export function createGetProfileController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const user = await profileQuery(dataSource.manager, getUserId(request)).getOne()
    if (!user) throw new HttpError(401, 'Your session is invalid. Please sign in again.')
    response.status(200).json({ success: true, profile: profileResponse(user, environment) })
  }
}

export function createUpdateProfileController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const userId = getUserId(request)
    if (typeof request.body !== 'object' || request.body === null || Array.isArray(request.body)) {
      throw new HttpError(400, 'Provide your professional profile details.')
    }
    const body = request.body as Record<string, unknown>
    const professionProfile = normalizeIdentityProfile({
      profession: body.profession,
      professionOther: body.professionOther,
      organization: body.organization,
      identityDocumentType: body.identityDocumentType ?? 'NATIONAL_ID',
      identityCountry: body.identityCountry ?? 'UNSPECIFIED',
      identityNumber: body.identityNumber ?? 'UNSPECIFIED',
      identityConsent: Object.hasOwn(body, 'identityNumber') ? body.identityConsent : true,
    })
    const identityDetailsSubmitted = Object.hasOwn(body, 'identityNumber')
    const protectedIdentity = identityDetailsSubmitted
      ? protectIdentityNumber(
        professionProfile.identityNumber,
        professionProfile.identityCountry,
        professionProfile.identityDocumentType,
        environment,
      )
      : null
    const user = await dataSource.transaction(async (manager) => {
      const users = manager.getRepository(User)
      const target = await profileQuery(manager, userId)
        .setLock('pessimistic_write')
        .getOne()
      if (!target) throw new HttpError(401, 'Your session is invalid. Please sign in again.')

      if (protectedIdentity) {
        await consumeStepUpAuthorization(
          manager,
          environment,
          userId,
          request.get('x-reauthentication-token'),
          'UPDATE_IDENTITY',
          null,
        )
        const duplicate = await users.createQueryBuilder('user')
          .where('user.identityNumberDigest = :digest', { digest: protectedIdentity.identityNumberDigest })
          .andWhere('user.id != :userId', { userId })
          .getOne()
        if (duplicate) {
          throw new HttpError(409, 'These identification details are already associated with an account.')
        }
        Object.assign(target, {
          identityDocumentType: professionProfile.identityDocumentType,
          identityCountry: professionProfile.identityCountry,
          identityNumberCiphertext: protectedIdentity.identityNumberCiphertext,
          identityNumberIv: protectedIdentity.identityNumberIv,
          identityNumberAuthTag: protectedIdentity.identityNumberAuthTag,
          identityNumberDigest: protectedIdentity.identityNumberDigest,
          identityConsentAt: new Date(),
          identityVerificationStatus: IdentityVerificationStatus.PENDING,
          identityReviewedAt: null,
          identityReviewedBy: null,
        })
      }

      target.profession = professionProfile.profession
      target.professionOther = professionProfile.professionOther
      target.organization = professionProfile.organization
      await users.save(target)
      await writeAuditLog(
        manager,
        request,
        AuditAction.IDENTITY_PROFILE_UPDATED,
        userId,
        null,
        environment,
        { identityDetailsUpdated: Boolean(protectedIdentity) },
      )
      return target
    })

    response.status(200).json({
      success: true,
      message: 'Your professional profile has been updated.',
      profile: profileResponse(user, environment),
    })
  }
}
