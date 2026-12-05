import type { RequestHandler } from 'express'
import type { DataSource } from 'typeorm'
import type { EnvironmentConfig } from '../config/environment.js'
import { AuditAction } from '../entities/AuditLog.js'
import {
  IdentityReviewDecision,
  IdentityVerificationDecisionRecord,
} from '../entities/IdentityVerificationDecision.js'
import { IdentityVerificationStatus, User } from '../entities/User.js'
import { requireAdminId } from '../middleware/adminAuthorization.js'
import { maskIdentityNumber } from '../services/identityProfile.service.js'
import { writeAuditLog } from '../services/auditLog.service.js'
import { HttpError } from '../types/http.js'

function parsePage(value: unknown): number {
  if (value === undefined) return 1
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new HttpError(400, 'Page must be a positive integer.')
  }
  const page = Number(value)
  if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) {
    throw new HttpError(400, 'Page is outside the supported range.')
  }
  return page
}

export function createIdentityVerificationQueueController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    requireAdminId(request)
    const page = parsePage(request.query.page)
    const status = request.query.status ?? IdentityVerificationStatus.PENDING
    if (
      status !== IdentityVerificationStatus.PENDING &&
      status !== IdentityVerificationStatus.APPROVED &&
      status !== IdentityVerificationStatus.REJECTED
    ) {
      throw new HttpError(400, 'Choose a valid identity review status.')
    }
    const pageSize = 25
    const query = dataSource.getRepository(User).createQueryBuilder('user')
      .addSelect([
        'user.identityNumberCiphertext',
        'user.identityNumberIv',
        'user.identityNumberAuthTag',
      ])
      .where('user.identityVerificationStatus = :status', { status })
      .andWhere('user.identityNumberDigest IS NOT NULL')
      .orderBy('user.createdAt', 'ASC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
    const [users, total] = await query.getManyAndCount()
    const histories = users.length
      ? await dataSource.getRepository(IdentityVerificationDecisionRecord).createQueryBuilder('decision')
        .leftJoin('decision.reviewer', 'reviewer')
        .addSelect(['reviewer.id', 'reviewer.fullName', 'reviewer.email'])
        .where('decision.userId IN (:...userIds)', { userIds: users.map((user) => user.id) })
        .orderBy('decision.createdAt', 'DESC')
        .getMany()
      : []
    const historyByUser = new Map<string, IdentityVerificationDecisionRecord[]>()
    for (const decision of histories) {
      const entries = historyByUser.get(decision.userId) ?? []
      entries.push(decision)
      historyByUser.set(decision.userId, entries)
    }

    response.status(200).json({
      success: true,
      status,
      applications: users.map((user) => ({
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        profession: user.profession,
        professionOther: user.professionOther,
        organization: user.organization,
        documentType: user.identityDocumentType,
        country: user.identityCountry,
        documentNumberMasked: maskIdentityNumber(user, environment),
        submittedAt: user.identityConsentAt,
        history: (historyByUser.get(user.id) ?? []).map((decision) => ({
          decision: decision.decision,
          reviewedAt: decision.createdAt,
          reviewer: decision.reviewer
            ? { fullName: decision.reviewer.fullName, email: decision.reviewer.email }
            : null,
        })),
      })),
      pagination: { page, pageSize, total },
    })
  }
}

export function createIdentityVerificationDecisionController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const reviewerId = requireAdminId(request)
    const userId = request.params.userId
    const body = request.body as Record<string, unknown> | null
    if (
      typeof userId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId) ||
      !body ||
      (body.decision !== IdentityReviewDecision.APPROVED && body.decision !== IdentityReviewDecision.REJECTED) ||
      body.confirmedOfflineReview !== true
    ) {
      throw new HttpError(400, 'Choose a decision and confirm that you reviewed the original document offline.')
    }
    if (userId === reviewerId) {
      throw new HttpError(400, 'Administrators cannot review their own identity application.')
    }
    const decision = body.decision as IdentityReviewDecision

    await dataSource.transaction(async (manager) => {
      const users = manager.getRepository(User)
      const user = await users.findOne({
        where: { id: userId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!user) throw new HttpError(404, 'The identity application could not be found.')
      if (!user.identityNumberDigest || !user.identityDocumentType || !user.identityCountry) {
        throw new HttpError(409, 'This account has not submitted identification details.')
      }
      if (user.identityVerificationStatus !== IdentityVerificationStatus.PENDING) {
        throw new HttpError(409, 'This identity application is no longer pending review.')
      }

      const reviewedAt = new Date()
      user.identityVerificationStatus = decision === IdentityReviewDecision.APPROVED
        ? IdentityVerificationStatus.APPROVED
        : IdentityVerificationStatus.REJECTED
      user.identityReviewedAt = reviewedAt
      user.identityReviewedBy = reviewerId
      await users.save(user)

      const decisions = manager.getRepository(IdentityVerificationDecisionRecord)
      await decisions.save(decisions.create({
        userId,
        reviewerId,
        decision,
        evidenceMethod: 'OFFLINE_DOCUMENT_REVIEW',
      }))
      await writeAuditLog(
        manager,
        request,
        AuditAction.IDENTITY_REVIEWED,
        reviewerId,
        null,
        environment,
        {
          targetUserId: userId,
          decision,
          evidenceMethod: 'OFFLINE_DOCUMENT_REVIEW',
        },
      )
    })

    response.status(200).json({
      success: true,
      message: decision === IdentityReviewDecision.APPROVED
        ? 'The identity review was recorded as approved.'
        : 'The identity review was recorded as rejected.',
    })
  }
}
