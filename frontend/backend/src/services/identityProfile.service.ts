import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import type { EnvironmentConfig } from '../config/environment.js'
import { IdentityDocumentType, Profession, type User } from '../entities/User.js'
import { HttpError } from '../types/http.js'

const cipherAlgorithm = 'aes-256-gcm'
const encryptionContext = 'securevault:identity-number:encryption:v1'
const digestContext = 'securevault:identity-number:duplicate-detection:v1'

export interface IdentityProfileInput {
  profession: Profession
  professionOther: string | null
  organization: string | null
  identityDocumentType: IdentityDocumentType
  identityCountry: string
  identityNumber: string
  identityConsent: boolean
}

export interface ProtectedIdentityNumber {
  identityNumberCiphertext: string
  identityNumberIv: string
  identityNumberAuthTag: string
  identityNumberDigest: string
}

function getMasterKey(environment: EnvironmentConfig): Buffer {
  const configured = environment.encryptionMasterKey
  if (!configured) {
    throw new HttpError(503, 'Identity information encryption is not configured.')
  }
  const key = Buffer.from(configured, 'base64')
  if (key.length !== 32 || key.toString('base64') !== configured) {
    throw new HttpError(503, 'Identity information encryption is not configured correctly.')
  }
  return key
}

function deriveKey(masterKey: Buffer, context: string): Buffer {
  return createHmac('sha256', masterKey).update(context).digest()
}

export function normalizeIdentityProfile(
  input: Record<string, unknown>,
): IdentityProfileInput {
  const profession = input.profession
  if (!Object.values(Profession).includes(profession as Profession)) {
    throw new HttpError(400, 'Choose a profession from the available options.')
  }
  const professionOther = typeof input.professionOther === 'string'
    ? input.professionOther.trim().replace(/\s+/g, ' ')
    : ''
  if (profession === Profession.OTHER && (!professionOther || professionOther.length > 120)) {
    throw new HttpError(400, 'Specify your profession in 1 to 120 characters.')
  }
  const organization = typeof input.organization === 'string'
    ? input.organization.trim().replace(/\s+/g, ' ')
    : ''
  if (organization.length > 160) {
    throw new HttpError(400, 'Organization must be 160 characters or fewer.')
  }
  const identityDocumentType = input.identityDocumentType
  if (!Object.values(IdentityDocumentType).includes(identityDocumentType as IdentityDocumentType)) {
    throw new HttpError(400, 'Choose National ID or Passport as your document type.')
  }
  if (typeof input.identityCountry !== 'string') {
    throw new HttpError(400, 'Enter the country that issued your identification document.')
  }
  const identityCountry = input.identityCountry.trim().replace(/\s+/g, ' ').toUpperCase()
  if (!/^[A-Z][A-Z .'-]{1,79}$/.test(identityCountry)) {
    throw new HttpError(400, 'Enter a valid identification country.')
  }
  if (typeof input.identityNumber !== 'string') {
    throw new HttpError(400, 'Enter your identification number.')
  }
  const identityNumber = input.identityNumber.toUpperCase().replace(/[\s-]/g, '')
  if (!/^[A-Z0-9]{4,32}$/.test(identityNumber)) {
    throw new HttpError(400, 'Identification numbers must contain 4 to 32 letters or digits.')
  }
  if (
    (identityCountry === 'KENYA' || identityCountry === 'KE') &&
    identityDocumentType === IdentityDocumentType.NATIONAL_ID &&
    !/^\d{7,8}$/.test(identityNumber)
  ) {
    throw new HttpError(400, 'Kenyan National ID numbers must contain 7 or 8 digits.')
  }
  if (input.identityConsent !== true) {
    throw new HttpError(400, 'Consent to the identity-data privacy notice is required.')
  }

  return {
    profession: profession as Profession,
    professionOther: profession === Profession.OTHER ? professionOther : null,
    organization: organization || null,
    identityDocumentType: identityDocumentType as IdentityDocumentType,
    identityCountry,
    identityNumber,
    identityConsent: true,
  }
}

export function protectIdentityNumber(
  identityNumber: string,
  identityCountry: string,
  identityDocumentType: IdentityDocumentType,
  environment: EnvironmentConfig,
): ProtectedIdentityNumber {
  const masterKey = getMasterKey(environment)
  const iv = randomBytes(12)
  const cipher = createCipheriv(cipherAlgorithm, deriveKey(masterKey, encryptionContext), iv)
  cipher.setAAD(Buffer.from(encryptionContext))
  const ciphertext = Buffer.concat([
    cipher.update(identityNumber, 'utf8'),
    cipher.final(),
  ])
  const digest = createHmac('sha256', deriveKey(masterKey, digestContext))
    .update(`${identityCountry}:${identityDocumentType}:${identityNumber}`)
    .digest('hex')

  return {
    identityNumberCiphertext: ciphertext.toString('base64'),
    identityNumberIv: iv.toString('base64'),
    identityNumberAuthTag: cipher.getAuthTag().toString('base64'),
    identityNumberDigest: digest,
  }
}

export function maskIdentityNumber(user: User, environment: EnvironmentConfig): string | null {
  if (
    !user.identityNumberCiphertext ||
    !user.identityNumberIv ||
    !user.identityNumberAuthTag
  ) {
    return null
  }
  try {
    const decipher = createDecipheriv(
      cipherAlgorithm,
      deriveKey(getMasterKey(environment), encryptionContext),
      Buffer.from(user.identityNumberIv, 'base64'),
    )
    decipher.setAAD(Buffer.from(encryptionContext))
    decipher.setAuthTag(Buffer.from(user.identityNumberAuthTag, 'base64'))
    const identityNumber = Buffer.concat([
      decipher.update(Buffer.from(user.identityNumberCiphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8')
    return `••••${identityNumber.slice(-4)}`
  } catch {
    throw new HttpError(503, 'Stored identity information could not be decrypted.')
  }
}

export function profileResponse(user: User, environment: EnvironmentConfig) {
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    profession: user.profession,
    professionOther: user.professionOther,
    organization: user.organization,
    identityDocumentType: user.identityDocumentType,
    identityCountry: user.identityCountry,
    identityNumberMasked: maskIdentityNumber(user, environment),
    identityVerificationStatus: user.identityVerificationStatus,
    identityConsentAt: user.identityConsentAt,
    identityReviewedAt: user.identityReviewedAt,
  }
}
