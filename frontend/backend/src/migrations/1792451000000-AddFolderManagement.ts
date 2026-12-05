import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddFolderManagement1792451000000 implements MigrationInterface {
  name = 'AddFolderManagement1792451000000'

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE "folders" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "owner_id" uuid NOT NULL,
      "parent_id" uuid,
      "deleted_by_folder_id" uuid,
      "name" character varying(512) NOT NULL,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now(),
      "deleted_at" timestamptz,
      CONSTRAINT "PK_folders" PRIMARY KEY ("id"),
      CONSTRAINT "FK_folders_owner" FOREIGN KEY ("owner_id")
        REFERENCES "users"("id") ON DELETE RESTRICT,
      CONSTRAINT "FK_folders_parent" FOREIGN KEY ("parent_id")
        REFERENCES "folders"("id") ON DELETE CASCADE
    )`)
    await queryRunner.query(`CREATE INDEX "IDX_folders_owner_parent"
      ON "folders" ("owner_id", "parent_id")`)
    await queryRunner.query(`CREATE UNIQUE INDEX "UQ_folders_owner_parent_name_active"
      ON "folders" (
        "owner_id",
        COALESCE("parent_id", '00000000-0000-0000-0000-000000000000'::uuid),
        lower("name")
      ) WHERE "deleted_at" IS NULL`)
    await queryRunner.query(`ALTER TABLE "files"
      ADD "folder_id" uuid,
      ADD "deleted_by_folder_id" uuid,
      ADD CONSTRAINT "FK_files_folder" FOREIGN KEY ("folder_id")
        REFERENCES "folders"("id") ON DELETE SET NULL`)
    await queryRunner.query(`CREATE INDEX "IDX_files_owner_folder_id"
      ON "files" ("owner_id", "folder_id")`)
    await queryRunner.query(`DO $$
      DECLARE
        file_row RECORD;
        folder_segment text;
        parent_folder_id uuid;
        current_folder_id uuid;
      BEGIN
        FOR file_row IN
          SELECT "id", "owner_id", "folder"
          FROM "files"
          WHERE btrim("folder") <> ''
        LOOP
          parent_folder_id := NULL;
          FOREACH folder_segment IN ARRAY string_to_array(trim(both '/' from file_row."folder"), '/')
          LOOP
            folder_segment := btrim(folder_segment);
            IF folder_segment = '' THEN
              CONTINUE;
            END IF;
            current_folder_id := NULL;
            SELECT "id" INTO current_folder_id
            FROM "folders"
            WHERE "owner_id" = file_row."owner_id"
              AND "parent_id" IS NOT DISTINCT FROM parent_folder_id
              AND lower("name") = lower(folder_segment)
              AND "deleted_at" IS NULL;
            IF current_folder_id IS NULL THEN
              INSERT INTO "folders" ("owner_id", "parent_id", "name")
              VALUES (file_row."owner_id", parent_folder_id, folder_segment)
              RETURNING "id" INTO current_folder_id;
            END IF;
            parent_folder_id := current_folder_id;
          END LOOP;
          UPDATE "files" SET "folder_id" = parent_folder_id WHERE "id" = file_row."id";
        END LOOP;
      END;
    $$`)
    for (const action of [
      'FILE_MOVED',
      'FILE_COPIED',
      'FOLDER_CREATED',
      'FOLDER_RENAMED',
      'FOLDER_MOVED',
      'FOLDER_DELETED',
      'FOLDER_RESTORED',
    ]) {
      await queryRunner.query(`ALTER TYPE "audit_action_enum" ADD VALUE IF NOT EXISTS '${action}'`)
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "files"
      DROP CONSTRAINT "FK_files_folder",
      DROP COLUMN "deleted_by_folder_id",
      DROP COLUMN "folder_id"`)
    await queryRunner.query(`DROP TABLE "folders" CASCADE`)
  }
}
