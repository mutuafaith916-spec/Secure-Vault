import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import type { EnvironmentConfig } from '../src/config/environment.js'
import {
  IdentityDocumentType,
  IdentityVerificationStatus,
  Profession,
  UserRole,
  type User,
} from '../src/entities/User.js'
import {
  maskIdentityNumber,
  normalizeIdentityProfile,
  protectIdentityNumber,
} from '../src/services/identityProfile.service.js'
import { HttpError } from '../src/types/http.js'

const environment: EnvironmentConfig = {
  nodeEnv: 'test',
  port: 3000,
  corsOrigin: 'http://localhost:5179',
  databaseUrl: '',
  encryptionMasterKey: randomBytes(32).toString('base64'),
  securityAlertEmails: [],
}

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    profession: Profession.HEALTHCARE,
    professionOther: '',
    organization: '  Nairobi   Clinic ',
    identityDocumentType: IdentityDocumentType.NATIONAL_ID,
    identityCountry: ' kenya ',
    identityNumber: '1234-567',
    identityConsent: true,
    ...overrides,
  }
}

test('identity profile normalization validates consent and known national ID format', () => {
  const profile = normalizeIdentityProfile(validInput())
  assert.equal(profile.profession, Profession.HEALTHCARE)
  assert.equal(profile.organization, 'Nairobi Clinic')
  assert.equal(profile.identityCountry, 'KENYA')
  assert.equal(profile.identityNumber, '1234567')
  assert.equal(profile.professionOther, null)

  assert.throws(
    () => normalizeIdentityProfile(validInput({ identityConsent: false })),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  )
  assert.throws(
    () => normalizeIdentityProfile(validInput({ identityNumber: '123456' })),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  )
  assert.throws(
    () => normalizeIdentityProfile(validInput({ profession: Profession.OTHER, professionOther: '' })),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  )
})

test('identity numbers are AES-GCM encrypted, keyed for duplicate detection, and masked', () => {
  const profile = normalizeIdentityProfile(validInput())
  const first = protectIdentityNumber(
    profile.identityNumber,
    profile.identityCountry,
    profile.identityDocumentType,
    environment,
  )
  const second = protectIdentityNumber(
    profile.identityNumber,
    profile.identityCountry,
    profile.identityDocumentType,
    environment,
  )
  assert.notEqual(first.identityNumberCiphertext, profile.identityNumber)
  assert.notEqual(first.identityNumberCiphertext, second.identityNumberCiphertext)
  assert.equal(first.identityNumberDigest, second.identityNumberDigest)

  const user = {
    identityNumberCiphertext: first.identityNumberCiphertext,
    identityNumberIv: first.identityNumberIv,
    identityNumberAuthTag: first.identityNumberAuthTag,
  } as User
  assert.equal(maskIdentityNumber(user, environment), '••••4567')
  assert.equal(maskIdentityNumber({} as User, environment), null)
})

test('unsubmitted legacy profile remains pending without requiring account recreation', () => {
  const legacyUser = {
    id: 'legacy-user',
    role: UserRole.USER,
    profession: null,
    identityVerificationStatus: IdentityVerificationStatus.PENDING,
    identityNumberCiphertext: null,
    identityNumberIv: null,
    identityNumberAuthTag: null,
  } as User
  assert.equal(maskIdentityNumber(legacyUser, environment), null)
})

test('identity encryption requires the configured master key', () => {
  const profile = normalizeIdentityProfile(validInput())
  assert.throws(
    () => protectIdentityNumber(
      profile.identityNumber,
      profile.identityCountry,
      profile.identityDocumentType,
      { ...environment, encryptionMasterKey: undefined },
    ),
    (error: unknown) => error instanceof HttpError && error.statusCode === 503,
  )
})
