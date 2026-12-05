import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
  UpdateDateColumn,
} from 'typeorm'
import { AuditLog } from './AuditLog.js'
import { FileEntity } from './File.js'
import { FileShare } from './FileShare.js'
import { RefreshToken } from './RefreshToken.js'

export enum UserRole {
  USER = 'USER',
  ADMIN = 'ADMIN',
}

export enum Profession {
  HEALTHCARE = 'HEALTHCARE',
  LEGAL = 'LEGAL',
  FINANCE = 'FINANCE',
  EDUCATION = 'EDUCATION',
  BUSINESS = 'BUSINESS',
  IT_CYBERSECURITY = 'IT_CYBERSECURITY',
  GOVERNMENT = 'GOVERNMENT',
  STUDENT = 'STUDENT',
  OTHER = 'OTHER',
}

export enum IdentityDocumentType {
  NATIONAL_ID = 'NATIONAL_ID',
  PASSPORT = 'PASSPORT',
}

export enum IdentityVerificationStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

@Entity({ name: 'users' })
@Index('UQ_users_email', ['email'], { unique: true })
@Index('UQ_users_identity_number_digest', ['identityNumberDigest'], {
  unique: true,
  where: '"identity_number_digest" IS NOT NULL',
})
export class User {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'full_name', type: 'varchar', length: 160 })
  fullName!: string

  @Column({ type: 'varchar', length: 320 })
  email!: string

  @Column({ name: 'password_hash', type: 'varchar', length: 255, select: false })
  passwordHash!: string

  @Column({ type: 'enum', enum: UserRole, enumName: 'user_role_enum', default: UserRole.USER })
  role!: UserRole

  @Column({ name: 'auth_version', type: 'integer', default: 0 })
  authVersion!: number

  @Column({ name: 'storage_quota_bytes', type: 'bigint', nullable: true })
  storageQuotaBytes!: string | null

  @Column({ name: 'email_verified_at', type: 'timestamptz', nullable: true })
  emailVerifiedAt!: Date | null

  @Column({ type: 'varchar', length: 40, nullable: true })
  profession!: Profession | null

  @Column({ name: 'profession_other', type: 'varchar', length: 120, nullable: true })
  professionOther!: string | null

  @Column({ type: 'varchar', length: 160, nullable: true })
  organization!: string | null

  @Column({ name: 'identity_document_type', type: 'varchar', length: 16, nullable: true })
  identityDocumentType!: IdentityDocumentType | null

  @Column({ name: 'identity_country', type: 'varchar', length: 80, nullable: true })
  identityCountry!: string | null

  @Column({ name: 'identity_number_ciphertext', type: 'text', nullable: true, select: false })
  identityNumberCiphertext!: string | null

  @Column({ name: 'identity_number_iv', type: 'varchar', length: 32, nullable: true, select: false })
  identityNumberIv!: string | null

  @Column({ name: 'identity_number_auth_tag', type: 'varchar', length: 32, nullable: true, select: false })
  identityNumberAuthTag!: string | null

  @Column({ name: 'identity_number_digest', type: 'varchar', length: 64, nullable: true, select: false })
  identityNumberDigest!: string | null

  @Column({ name: 'identity_consent_at', type: 'timestamptz', nullable: true })
  identityConsentAt!: Date | null

  @Column({
    name: 'identity_verification_status',
    type: 'varchar',
    length: 16,
    default: IdentityVerificationStatus.PENDING,
  })
  identityVerificationStatus!: IdentityVerificationStatus

  @Column({ name: 'identity_reviewed_at', type: 'timestamptz', nullable: true })
  identityReviewedAt!: Date | null

  @Column({ name: 'identity_reviewed_by', type: 'uuid', nullable: true })
  identityReviewedBy!: string | null

  @Column({ name: 'failed_login_attempts', type: 'integer', default: 0 })
  failedLoginAttempts!: number

  @Column({ name: 'login_locked_until', type: 'timestamptz', nullable: true })
  loginLockedUntil!: Date | null

  @Column({ name: 'mfa_secret', type: 'text', nullable: true, select: false })
  mfaSecret!: string | null

  @Column({ name: 'mfa_enabled', type: 'boolean', default: false })
  mfaEnabled!: boolean

  @Column({ name: 'mfa_last_used_step', type: 'bigint', default: -1 })
  mfaLastUsedStep!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

  @OneToMany(() => FileEntity, (file) => file.owner)
  files!: Relation<FileEntity[]>

  @OneToMany(() => AuditLog, (auditLog) => auditLog.user)
  auditLogs!: Relation<AuditLog[]>

  @OneToMany(() => RefreshToken, (refreshToken) => refreshToken.user)
  refreshTokens!: Relation<RefreshToken[]>

  @OneToMany(() => FileShare, (fileShare) => fileShare.sharedByUser)
  sharesCreated!: Relation<FileShare[]>

  @OneToMany(() => FileShare, (fileShare) => fileShare.sharedWithUser)
  sharesReceived!: Relation<FileShare[]>
}
