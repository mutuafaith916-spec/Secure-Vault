import type { MigrationInterface, QueryRunner } from 'typeorm'

export class AddSecurityCenter1792448000000 implements MigrationInterface {
  name = 'AddSecurityCenter1792448000000'

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "refresh_tokens"
      ADD "session_id" uuid,
      ADD "ip_address" inet,
      ADD "user_agent" character varying(512),
      ADD "device_name" character varying(80),
      ADD "browser_name" character varying(80),
      ADD "last_activity_at" timestamptz,
      ADD "revoked_reason" character varying(40)`)
    await queryRunner.query(`CREATE INDEX "IDX_refresh_tokens_session_id"
      ON "refresh_tokens" ("session_id")`)
    await queryRunner.query(`ALTER TABLE "files"
      ADD "classification" character varying(24) NOT NULL DEFAULT 'STANDARD'`)
    await queryRunner.query(`ALTER TYPE "audit_action_enum"
      ADD VALUE IF NOT EXISTS 'LOGIN_ACTIVITY_REPORTED'`)
    await queryRunner.query(`CREATE TABLE "step_up_challenges" (
      "id" uuid NOT NULL DEFAULT gen_random_uuid(),
      "challenge_id" uuid NOT NULL,
      "user_id" uuid NOT NULL,
      "action" character varying(64) NOT NULL,
      "resource_id" character varying(128),
      "code_hash" character varying(64) NOT NULL,
      "expires_at" timestamptz NOT NULL,
      "sent_at" timestamptz NOT NULL,
      "attempts" smallint NOT NULL DEFAULT 0,
      "consumed_at" timestamptz,
      "authorization_id" uuid,
      "authorization_expires_at" timestamptz,
      "authorization_used_at" timestamptz,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT "PK_step_up_challenges" PRIMARY KEY ("id"),
      CONSTRAINT "UQ_step_up_challenges_challenge_id" UNIQUE ("challenge_id"),
      CONSTRAINT "CHK_step_up_challenges_attempts" CHECK ("attempts" BETWEEN 0 AND 5),
      CONSTRAINT "FK_step_up_challenges_user" FOREIGN KEY ("user_id")
        REFERENCES "users"("id") ON DELETE CASCADE
    )`)
    await queryRunner.query(`CREATE INDEX "IDX_step_up_challenges_user_expiry"
      ON "step_up_challenges" ("user_id", "expires_at")`)
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "step_up_challenges"`)
    await queryRunner.query(`ALTER TABLE "files" DROP COLUMN "classification"`)
    await queryRunner.query(`DROP INDEX "IDX_refresh_tokens_session_id"`)
    await queryRunner.query(`ALTER TABLE "refresh_tokens"
      DROP COLUMN "session_id",
      DROP COLUMN "ip_address",
      DROP COLUMN "user_agent",
      DROP COLUMN "device_name",
      DROP COLUMN "browser_name",
      DROP COLUMN "last_activity_at",
      DROP COLUMN "revoked_reason"`)
  }
}
