import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm'
import { User } from './User.js'

@Entity({ name: 'step_up_challenges' })
@Index('UQ_step_up_challenges_challenge_id', ['challengeId'], { unique: true })
@Index('IDX_step_up_challenges_user_expiry', ['userId', 'expiresAt'])
export class StepUpChallenge {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'challenge_id', type: 'uuid' })
  challengeId!: string

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string

  @Column({ type: 'varchar', length: 64 })
  action!: string

  @Column({ name: 'resource_id', type: 'varchar', length: 128, nullable: true })
  resourceId!: string | null

  @Column({ name: 'code_hash', type: 'varchar', length: 64 })
  codeHash!: string

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date

  @Column({ name: 'sent_at', type: 'timestamptz' })
  sentAt!: Date

  @Column({ type: 'smallint', default: 0 })
  attempts!: number

  @Column({ name: 'consumed_at', type: 'timestamptz', nullable: true })
  consumedAt!: Date | null

  @Column({ name: 'authorization_id', type: 'uuid', nullable: true })
  authorizationId!: string | null

  @Column({ name: 'authorization_expires_at', type: 'timestamptz', nullable: true })
  authorizationExpiresAt!: Date | null

  @Column({ name: 'authorization_used_at', type: 'timestamptz', nullable: true })
  authorizationUsedAt!: Date | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => User, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'FK_step_up_challenges_user' })
  user!: Relation<User>
}
