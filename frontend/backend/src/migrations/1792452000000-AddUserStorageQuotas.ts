import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddUserStorageQuotas1792452000000 implements MigrationInterface {
  name = 'AddUserStorageQuotas1792452000000'

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users"
      ADD "storage_quota_bytes" bigint,
      ADD CONSTRAINT "CHK_users_storage_quota_nonnegative"
        CHECK ("storage_quota_bytes" IS NULL OR "storage_quota_bytes" >= 0)`)
    await queryRunner.query(`ALTER TYPE "audit_action_enum"
      ADD VALUE IF NOT EXISTS 'STORAGE_QUOTA_CHANGED'`)
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users"
      DROP CONSTRAINT "CHK_users_storage_quota_nonnegative",
      DROP COLUMN "storage_quota_bytes"`)
  }
}
