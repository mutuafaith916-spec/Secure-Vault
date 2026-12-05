import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Request, Response } from 'express'
import type { DataSource } from 'typeorm'
import type { EnvironmentConfig } from '../src/config/environment.js'
import { AuditLog } from '../src/entities/AuditLog.js'
import {
  IdentityReviewDecision,
  IdentityVerificationDecisionRecord,
} from '../src/entities/IdentityVerificationDecision.js'
import { IdentityDocumentType, IdentityVerificationStatus, Profession, User, UserRole } from '../src/entities/User.js'
import { createIdentityVerificationDecisionController } from '../src/controllers/identityVerificationController.js'
import { HttpError } from '../src/types/http.js'

const adminId = 'c213a2f9-3d3d-4c12-9abe-541022f860de'
const environment: EnvironmentConfig = {
  nodeEnv: 'test',
  port: 3000,
  corsOrigin: 'http://localhost:5179',
  databaseUrl: '',
  securityAlertEmails: [],
}

function createFixture() {
  const users = new Map<string, User>()
  const decisions: IdentityVerificationDecisionRecord[] = []
  const auditLogs: AuditLog[] = []
  const decisionRepository = {
    create(value: Partial<IdentityVerificationDecisionRecord>) {
      return { id: randomUUID(), ...value } as IdentityVerificationDecisionRecord
    },
    async save(value: IdentityVerificationDecisionRecord) {
      decisions.push(value)
      return value
    },
  }
  const userRepository = {
    async findOne(options: { where: { id: string } }) {
      return users.get(options.where.id) ?? null
    },
    async save(value: User) {
      users.set(value.id, value)
      return value
    },
  }
  const auditRepository = {
    async find() {
      return auditLogs
    },
    create(value: Partial<AuditLog>) {
      return value as AuditLog
    },
    async save(value: AuditLog) {
      auditLogs.push(value)
      return value
    },
  }
  const manager = {
    getRepository(entity: unknown) {
      if (entity === User) return userRepository
      if (entity === IdentityVerificationDecisionRecord) return decisionRepository
      if (entity === AuditLog) return auditRepository
      throw new Error('Unexpected repository request')
    },
    async query(sql: string) {
      return sql.includes('::inet')
        ? [{ ip_address: '127.0.0.1' }]
        : []
    },
  }
  const dataSource = {
    async transaction<T>(callback: (transactionManager: typeof manager) => Promise<T>) {
      return callback(manager)
    },
  } as unknown as DataSource
  return { dataSource, users, decisions, auditLogs }
}

function createPendingUser(id: string): User {
  return {
    id,
    fullName: 'Identity Applicant',
    email: 'applicant@example.test',
    role: UserRole.USER,
    profession: Profession.HEALTHCARE,
    identityDocumentType: IdentityDocumentType.NATIONAL_ID,
    identityCountry: 'KENYA',
    identityNumberDigest: 'a'.repeat(64),
    identityVerificationStatus: IdentityVerificationStatus.PENDING,
    identityReviewedAt: null,
    identityReviewedBy: null,
  } as User
}

async function submitDecision(
  dataSource: DataSource,
  userId: string,
  decision: IdentityReviewDecision,
  confirmedOfflineReview = true,
) {
  const request = {
    user: { id: adminId, role: UserRole.ADMIN },
    params: { userId },
    body: { decision, confirmedOfflineReview },
    ip: '127.0.0.1',
    get: () => 'identity-review-test',
  } as unknown as Request
  const result: { statusCode: number; body: Record<string, unknown> | null } = {
    statusCode: 0,
    body: null,
  }
  const response = {
    status(code: number) {
      result.statusCode = code
      return this
    },
    json(body: Record<string, unknown>) {
      result.body = body
      return this
    },
  } as unknown as Response
  try {
    await createIdentityVerificationDecisionController(dataSource, environment)(request, response, (error) => {
      if (error) throw error
    })
  } catch (error) {
    if (!(error instanceof HttpError)) throw error
    result.statusCode = error.statusCode
    result.body = { success: false, message: error.message }
  }
  return result
}

test('admin approval records status, reviewer, immutable history, and audit event', async () => {
  const fixture = createFixture()
  const applicant = createPendingUser(randomUUID())
  fixture.users.set(applicant.id, applicant)

  const result = await submitDecision(fixture.dataSource, applicant.id, IdentityReviewDecision.APPROVED)

  assert.equal(result.statusCode, 200)
  assert.equal(applicant.identityVerificationStatus, IdentityVerificationStatus.APPROVED)
  assert.equal(applicant.identityReviewedBy, adminId)
  assert.ok(applicant.identityReviewedAt instanceof Date)
  assert.equal(fixture.decisions.length, 1)
  assert.equal(fixture.decisions[0].decision, IdentityReviewDecision.APPROVED)
  assert.equal(fixture.decisions[0].evidenceMethod, 'OFFLINE_DOCUMENT_REVIEW')
  assert.equal(fixture.auditLogs[0].action, 'IDENTITY_REVIEWED')

  const repeated = await submitDecision(fixture.dataSource, applicant.id, IdentityReviewDecision.REJECTED)
  assert.equal(repeated.statusCode, 409)
  assert.equal(fixture.decisions.length, 1)
})

test('admin rejection is recorded and unconfirmed offline reviews are refused', async () => {
  const fixture = createFixture()
  const applicant = createPendingUser(randomUUID())
  fixture.users.set(applicant.id, applicant)

  const unconfirmed = await submitDecision(
    fixture.dataSource,
    applicant.id,
    IdentityReviewDecision.REJECTED,
    false,
  )
  assert.equal(unconfirmed.statusCode, 400)
  assert.equal(applicant.identityVerificationStatus, IdentityVerificationStatus.PENDING)
  assert.equal(fixture.decisions.length, 0)

  const rejected = await submitDecision(fixture.dataSource, applicant.id, IdentityReviewDecision.REJECTED)
  assert.equal(rejected.statusCode, 200)
  assert.equal(applicant.identityVerificationStatus, IdentityVerificationStatus.REJECTED)
  assert.equal(fixture.decisions[0].decision, IdentityReviewDecision.REJECTED)
})

test('identity review rejects self-review and unknown users', async () => {
  const fixture = createFixture()
  const applicant = createPendingUser(randomUUID())
  fixture.users.set(applicant.id, applicant)
  const selfReview = await submitDecision(fixture.dataSource, adminId, IdentityReviewDecision.APPROVED)
  assert.equal(selfReview.statusCode, 400)
  const missing = await submitDecision(fixture.dataSource, randomUUID(), IdentityReviewDecision.APPROVED)
  assert.equal(missing.statusCode, 404)
})

test('identity review rejects applications without submitted identification', async () => {
  const fixture = createFixture()
  const applicant = createPendingUser(randomUUID())
  applicant.identityNumberDigest = null
  fixture.users.set(applicant.id, applicant)
  const result = await submitDecision(fixture.dataSource, applicant.id, IdentityReviewDecision.APPROVED)
  assert.equal(result.statusCode, 409)
  assert.equal(fixture.decisions.length, 0)
})
