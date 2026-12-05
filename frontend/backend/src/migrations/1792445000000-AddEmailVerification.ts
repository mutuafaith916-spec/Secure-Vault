import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddEmailVerification1792445000000 implements MigrationInterface {
  name = 'AddEmailVerification1792445000000'

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users"
      ADD "email_verified_at" timestamptz`)
    await queryRunner.query(`CREATE TABLE "email_verification_tokens" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "user_id" uuid NOT NULL,
      "token_hash" character varying(64) NOT NULL,
      "expires_at" timestamptz NOT NULL,
      "sent_at" timestamptz NOT NULL,
      "used_at" timestamptz,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_email_verification_tokens" PRIMARY KEY ("id"),
      CONSTRAINT "UQ_email_verification_tokens_token_hash" UNIQUE ("token_hash"),
      CONSTRAINT "FK_email_verification_tokens_user" FOREIGN KEY ("user_id")
        REFERENCES "users"("id") ON DELETE CASCADE
    )`)
    await queryRunner.query(`CREATE INDEX "IDX_email_verification_tokens_user_created"
      ON "email_verification_tokens" ("user_id", "created_at")`)
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "email_verification_tokens"`)
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "email_verified_at"`)
  }
}
