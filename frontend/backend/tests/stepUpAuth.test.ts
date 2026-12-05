import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import jwt from 'jsonwebtoken'
import type { DataSource, EntityManager } from 'typeorm'
import type { EnvironmentConfig } from '../src/config/environment.js'
import { StepUpChallenge } from '../src/entities/StepUpChallenge.js'
import {
  consumeStepUpAuthorization,
  verifyStepUpCode,
} from '../src/services/stepUpAuth.service.js'
import { HttpError } from '../src/types/http.js'

const userId = 'c213a2f9-3d3d-4c12-9abe-541022f860de'
const challengeId = 'b807b4f1-0254-4f48-a470-7cac4ddcd883'
const fileId = 'b0377bf0-0acd-4838-98e8-b0299b8a0d4c'
const secret = 'securevault-step-up-test-secret'
const environment: EnvironmentConfig = {
  nodeEnv: 'test',
  port: 3000,
  corsOrigin: 'http://localhost:5173',
  databaseUrl: '',
  jwtAccessSecret: secret,
  securityAlertEmails: [],
}

function createFixture() {
  const challenge = {
    challengeId,
    userId,
    action: 'FILE_SHARE',
    resourceId: fileId,
    codeHash: createHmac('sha256', secret)
      .update(`securevault-step-up:${challengeId}:123456`)
      .digest('hex'),
    expiresAt: new Date(Date.now() + 60_000),
    consumedAt: null,
    authorizationId: null,
    authorizationExpiresAt: null,
    authorizationUsedAt: null,
    attempts: 0,
  } as StepUpChallenge
  const repository = {
    async findOneBy(where: Partial<StepUpChallenge>) {
      return where.challengeId === challenge.challengeId &&
        where.userId === challenge.userId &&
        where.action === challenge.action &&
        where.resourceId === challenge.resourceId
        ? challenge
        : null
    },
    async findOne(options: { where: Partial<StepUpChallenge> }) {
      return options.where.authorizationId === challenge.authorizationId &&
        options.where.userId === challenge.userId &&
        options.where.action === challenge.action &&
        options.where.resourceId === challenge.resourceId
        ? challenge
        : null
    },
    async save(value: StepUpChallenge) {
      Object.assign(challenge, value)
      return challenge
    },
  }
  const dataSource = {
    getRepository(entity: typeof StepUpChallenge) {
      assert.equal(entity, StepUpChallenge)
      return repository
    },
  } as unknown as DataSource
  const manager = {
    getRepository(entity: typeof StepUpChallenge) {
      assert.equal(entity, StepUpChallenge)
      return repository
    },
  } as unknown as EntityManager
  const challengeToken = jwt.sign(
    { tokenType: 'step-up-challenge', action: 'FILE_SHARE', resourceId: fileId },
    secret,
    { subject: userId, jwtid: challengeId, expiresIn: '5m' },
  )
  return { challenge, dataSource, manager, challengeToken }
}

test('step-up authorization is action/resource bound and single use', async () => {
  const { challenge, dataSource, manager, challengeToken } = createFixture()
  const authorizationToken = await verifyStepUpCode(
    dataSource,
    environment,
    userId,
    challengeToken,
    '123456',
  )

  await assert.rejects(
    consumeStepUpAuthorization(manager, environment, userId, authorizationToken, 'FILE_SHARE', 'another-file'),
    (error: unknown) => error instanceof HttpError && error.statusCode === 403,
  )
  await consumeStepUpAuthorization(
    manager,
    environment,
    userId,
    authorizationToken,
    'FILE_SHARE',
    fileId,
  )
  assert.ok(challenge.authorizationUsedAt)
  await assert.rejects(
    consumeStepUpAuthorization(manager, environment, userId, authorizationToken, 'FILE_SHARE', fileId),
    (error: unknown) => error instanceof HttpError && error.statusCode === 403,
  )
})

test('wrong step-up codes are rejected and counted', async () => {
  const { challengeToken, dataSource, challenge } = createFixture()
  await assert.rejects(
    verifyStepUpCode(dataSource, environment, userId, challengeToken, '000000'),
    (error: unknown) => error instanceof HttpError && error.statusCode === 401,
  )
  assert.equal(challenge.attempts, 1)
})

test('a missing step-up authorization is rejected with a challenge response', async () => {
  const { manager } = createFixture()
  await assert.rejects(
    consumeStepUpAuthorization(manager, environment, userId, undefined, 'FILE_SHARE', fileId),
    (error: unknown) => error instanceof HttpError && error.statusCode === 428,
  )
})
