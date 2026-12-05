import type { MigrationInterface, QueryRunner } from 'typeorm'

export class ClassificationBasedFileEncryption1792453000000 implements MigrationInterface {
  name = 'ClassificationBasedFileEncryption1792453000000'

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "files"
      ALTER COLUMN "encryption_version" DROP NOT NULL,
      ALTER COLUMN "encryption_iv" DROP NOT NULL,
      ALTER COLUMN "encryption_auth_tag" DROP NOT NULL`)
    await queryRunner.query(`ALTER TABLE "file_versions"
      ALTER COLUMN "encryption_version" DROP NOT NULL,
      ALTER COLUMN "encryption_iv" DROP NOT NULL,
      ALTER COLUMN "encryption_auth_tag" DROP NOT NULL`)
    await queryRunner.query(`ALTER TABLE "backups"
      ADD "content_sha256" character varying(64),
      ADD "encrypted_sha256" character varying(64)`)
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const records = await queryRunner.query(`SELECT
      (SELECT COUNT(*) FROM "files" WHERE "encryption_version" IS NULL) +
      (SELECT COUNT(*) FROM "file_versions" WHERE "encryption_version" IS NULL) AS "plaintext_records"`) as Array<{
        plaintext_records: string
      }>
    if (Number(records[0]?.plaintext_records ?? 0) > 0) {
      throw new Error(
        'Cannot revert classification-based encryption while plaintext standard file records exist.',
      )
    }
    await queryRunner.query(`ALTER TABLE "backups"
      DROP COLUMN "encrypted_sha256",
      DROP COLUMN "content_sha256"`)
    await queryRunner.query(`ALTER TABLE "file_versions"
      ALTER COLUMN "encryption_version" SET NOT NULL,
      ALTER COLUMN "encryption_iv" SET NOT NULL,
      ALTER COLUMN "encryption_auth_tag" SET NOT NULL`)
    await queryRunner.query(`ALTER TABLE "files"
      ALTER COLUMN "encryption_version" SET NOT NULL,
      ALTER COLUMN "encryption_iv" SET NOT NULL,
      ALTER COLUMN "encryption_auth_tag" SET NOT NULL`)
  }
}
