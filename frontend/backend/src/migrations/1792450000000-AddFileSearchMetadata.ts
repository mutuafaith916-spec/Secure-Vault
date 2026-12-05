import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddFileSearchMetadata1792450000000 implements MigrationInterface {
  name = 'AddFileSearchMetadata1792450000000'

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "files"
      ADD "folder" character varying(512) NOT NULL DEFAULT '',
      ADD "tags" text[] NOT NULL DEFAULT '{}'`)
    await queryRunner.query(`CREATE INDEX "IDX_files_owner_folder"
      ON "files" ("owner_id", "folder")`)
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_files_owner_folder"`)
    await queryRunner.query(`ALTER TABLE "files"
      DROP COLUMN "tags",
      DROP COLUMN "folder"`)
  }
}
