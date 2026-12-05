import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddFileVersionHistory1792449000000 implements MigrationInterface {
  name = 'AddFileVersionHistory1792449000000'

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "files"
      ADD "current_version" integer NOT NULL DEFAULT 1,
      ADD "current_version_user_id" uuid`)
    await queryRunner.query(`ALTER TABLE "files"
      ADD CONSTRAINT "FK_files_current_version_user"
      FOREIGN KEY ("current_version_user_id") REFERENCES "users"("id") ON DELETE SET NULL`)
    await queryRunner.query(`CREATE TABLE "file_versions" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "file_id" uuid NOT NULL,
      "version_number" integer NOT NULL,
      "original_name" character varying(1024) NOT NULL,
      "stored_name" character varying(255) NOT NULL,
      "file_size" bigint NOT NULL,
      "mime_type" character varying(255) NOT NULL,
      "encryption_version" smallint NOT NULL,
      "encryption_iv" character varying(128) NOT NULL,
      "encryption_auth_tag" character varying(128) NOT NULL,
      "content_sha256" character varying(64) NOT NULL,
      "encrypted_sha256" character varying(64) NOT NULL,
      "created_by" uuid,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_file_versions" PRIMARY KEY ("id"),
      CONSTRAINT "UQ_file_versions_file_number" UNIQUE ("file_id", "version_number"),
      CONSTRAINT "CHK_file_versions_version_number" CHECK ("version_number" > 0),
      CONSTRAINT "FK_file_versions_file" FOREIGN KEY ("file_id")
        REFERENCES "files"("id") ON DELETE CASCADE,
      CONSTRAINT "FK_file_versions_user" FOREIGN KEY ("created_by")
        REFERENCES "users"("id") ON DELETE SET NULL
    )`)
    await queryRunner.query(`CREATE INDEX "IDX_file_versions_file_created_at"
      ON "file_versions" ("file_id", "created_at")`)
    await queryRunner.query(`ALTER TYPE "audit_action_enum"
      ADD VALUE IF NOT EXISTS 'FILE_VERSION_CREATED'`)
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "file_versions"`)
    await queryRunner.query(`ALTER TABLE "files"
      DROP CONSTRAINT "FK_files_current_version_user",
      DROP COLUMN "current_version_user_id",
      DROP COLUMN "current_version"`)
  }
}
