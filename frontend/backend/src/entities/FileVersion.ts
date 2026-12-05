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
import { FileEntity } from './File.js'
import { User } from './User.js'

@Entity({ name: 'file_versions' })
@Index('UQ_file_versions_file_number', ['fileId', 'versionNumber'], { unique: true })
@Index('IDX_file_versions_file_created_at', ['fileId', 'createdAt'])
export class FileVersion {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'file_id', type: 'uuid' })
  fileId!: string

  @Column({ name: 'version_number', type: 'integer' })
  versionNumber!: number

  @Column({ name: 'original_name', type: 'varchar', length: 1024 })
  originalName!: string

  @Column({ name: 'stored_name', type: 'varchar', length: 255 })
  storedName!: string

  @Column({ name: 'file_size', type: 'bigint' })
  fileSize!: string

  @Column({ name: 'mime_type', type: 'varchar', length: 255 })
  mimeType!: string

  @Column({ name: 'encryption_version', type: 'smallint', nullable: true })
  encryptionVersion!: number | null

  @Column({ name: 'encryption_iv', type: 'varchar', length: 128, nullable: true })
  encryptionIv!: string | null

  @Column({ name: 'encryption_auth_tag', type: 'varchar', length: 128, nullable: true })
  encryptionAuthTag!: string | null

  @Column({ name: 'content_sha256', type: 'varchar', length: 64 })
  contentSha256!: string

  @Column({ name: 'encrypted_sha256', type: 'varchar', length: 64 })
  encryptedSha256!: string

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => FileEntity, (file) => file.versions, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'file_id', foreignKeyConstraintName: 'FK_file_versions_file' })
  file!: Relation<FileEntity>

  @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'created_by', foreignKeyConstraintName: 'FK_file_versions_user' })
  creator!: Relation<User | null>
}
