import {
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Column,
  type Relation,
} from 'typeorm'
import { User } from './User.js'

export enum IdentityReviewDecision {
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

@Entity({ name: 'identity_verification_decisions' })
@Index('IDX_identity_verification_decisions_user_created', ['userId', 'createdAt'])
export class IdentityVerificationDecisionRecord {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string

  @Column({ name: 'reviewer_id', type: 'uuid', nullable: true })
  reviewerId!: string | null

  @Column({ type: 'varchar', length: 16 })
  decision!: IdentityReviewDecision

  @Column({ name: 'evidence_method', type: 'varchar', length: 40 })
  evidenceMethod!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => User, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id', foreignKeyConstraintName: 'FK_identity_decisions_user' })
  user!: Relation<User>

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'reviewer_id', foreignKeyConstraintName: 'FK_identity_decisions_reviewer' })
  reviewer!: Relation<User | null>
}
