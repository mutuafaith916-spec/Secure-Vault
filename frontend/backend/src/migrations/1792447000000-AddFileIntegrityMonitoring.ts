import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddFileIntegrityMonitoring1792447000000 implements MigrationInterface {
  name = 'AddFileIntegrityMonitoring1792447000000'

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "files"
      ADD "content_sha256" character varying(64),
      ADD "encrypted_sha256" character varying(64)`)
    await queryRunner.query(
      `ALTER TYPE "audit_action_enum" ADD VALUE IF NOT EXISTS 'FILE_INTEGRITY_CHECKED'`,
    )
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "files"
      DROP COLUMN "encrypted_sha256",
      DROP COLUMN "content_sha256"`)
  }
}
