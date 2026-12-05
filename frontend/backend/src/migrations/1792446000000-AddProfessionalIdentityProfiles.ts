import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddProfessionalIdentityProfiles1792446000000 implements MigrationInterface {
  name = 'AddProfessionalIdentityProfiles1792446000000'

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "audit_action_enum" ADD VALUE IF NOT EXISTS 'IDENTITY_REVIEWED'`)
    await queryRunner.query(`ALTER TYPE "audit_action_enum" ADD VALUE IF NOT EXISTS 'IDENTITY_PROFILE_UPDATED'`)
    await queryRunner.query(`ALTER TABLE "users"
      ADD "profession" character varying(40),
      ADD "profession_other" character varying(120),
      ADD "organization" character varying(160),
      ADD "identity_document_type" character varying(16),
      ADD "identity_country" character varying(80),
      ADD "identity_number_ciphertext" text,
      ADD "identity_number_iv" character varying(32),
      ADD "identity_number_auth_tag" character varying(32),
      ADD "identity_number_digest" character varying(64),
      ADD "identity_consent_at" timestamptz,
      ADD "identity_verification_status" character varying(16) NOT NULL DEFAULT 'PENDING',
      ADD "identity_reviewed_at" timestamptz,
      ADD "identity_reviewed_by" uuid,
      ADD CONSTRAINT "CHK_users_identity_status"
        CHECK ("identity_verification_status" IN ('PENDING', 'APPROVED', 'REJECTED')),
      ADD CONSTRAINT "CHK_users_profession"
        CHECK ("profession" IS NULL OR "profession" IN (
          'HEALTHCARE', 'LEGAL', 'FINANCE', 'EDUCATION', 'BUSINESS',
          'IT_CYBERSECURITY', 'GOVERNMENT', 'STUDENT', 'OTHER'
        )),
      ADD CONSTRAINT "CHK_users_identity_document_type"
        CHECK ("identity_document_type" IS NULL OR "identity_document_type" IN ('NATIONAL_ID', 'PASSPORT')),
      ADD CONSTRAINT "FK_users_identity_reviewer" FOREIGN KEY ("identity_reviewed_by")
        REFERENCES "users"("id") ON DELETE SET NULL`)
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_users_identity_number_digest"
      ON "users" ("identity_number_digest")
      WHERE "identity_number_digest" IS NOT NULL`)
    await queryRunner.query(`CREATE TABLE "identity_verification_decisions" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "user_id" uuid NOT NULL,
      "reviewer_id" uuid,
      "decision" character varying(16) NOT NULL,
      "evidence_method" character varying(40) NOT NULL,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_identity_verification_decisions" PRIMARY KEY ("id"),
      CONSTRAINT "CHK_identity_decisions_decision" CHECK ("decision" IN ('APPROVED', 'REJECTED')),
      CONSTRAINT "CHK_identity_decisions_evidence_method"
        CHECK ("evidence_method" = 'OFFLINE_DOCUMENT_REVIEW'),
      CONSTRAINT "FK_identity_decisions_user" FOREIGN KEY ("user_id")
        REFERENCES "users"("id") ON DELETE CASCADE,
      CONSTRAINT "FK_identity_decisions_reviewer" FOREIGN KEY ("reviewer_id")
        REFERENCES "users"("id") ON DELETE SET NULL
    )`)
    await queryRunner.query(`CREATE INDEX "IDX_identity_verification_decisions_user_created"
      ON "identity_verification_decisions" ("user_id", "created_at")`)
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "identity_verification_decisions"`)
    await queryRunner.query(`DROP INDEX "UQ_users_identity_number_digest"`)
    await queryRunner.query(`ALTER TABLE "users"
      DROP CONSTRAINT "FK_users_identity_reviewer",
      DROP CONSTRAINT "CHK_users_identity_document_type",
      DROP CONSTRAINT "CHK_users_profession",
      DROP CONSTRAINT "CHK_users_identity_status",
      DROP COLUMN "identity_reviewed_by",
      DROP COLUMN "identity_reviewed_at",
      DROP COLUMN "identity_verification_status",
      DROP COLUMN "identity_consent_at",
      DROP COLUMN "identity_number_digest",
      DROP COLUMN "identity_number_auth_tag",
      DROP COLUMN "identity_number_iv",
      DROP COLUMN "identity_number_ciphertext",
      DROP COLUMN "identity_country",
      DROP COLUMN "identity_document_type",
      DROP COLUMN "organization",
      DROP COLUMN "profession_other",
      DROP COLUMN "profession"`)
  }
}
