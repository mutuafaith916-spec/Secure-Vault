import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
  UpdateDateColumn,
} from 'typeorm'
import { AuditLog } from './AuditLog.js'
import { Backup } from './Backup.js'
import { FileShare } from './FileShare.js'
import { FileVersion } from './FileVersion.js'
import { Folder } from './Folder.js'
import { User } from './User.js'

@Entity({ name: 'files' })
@Index('IDX_files_owner_created_at', ['ownerId', 'createdAt'])
export class FileEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId!: string

  @Column({ name: 'original_name', type: 'varchar', length: 1024 })
  originalName!: string

  @Column({ name: 'stored_name', type: 'varchar', length: 255 })
  storedName!: string

  @Column({ name: 'file_path', type: 'text' })
  filePath!: string

  @Column({ name: 'file_size', type: 'bigint' })
  fileSize!: string

  @Column({ name: 'mime_type', type: 'varchar', length: 255 })
  mimeType!: string

  @Column({ name: 'classification', type: 'varchar', length: 24, default: 'STANDARD' })
  classification!: 'STANDARD' | 'CONFIDENTIAL' | 'HIGHLY_CONFIDENTIAL'

  @Column({ name: 'folder', type: 'varchar', length: 512, default: '' })
  folder!: string

  @Column({ name: 'folder_id', type: 'uuid', nullable: true })
  folderId!: string | null

  @Column({ name: 'deleted_by_folder_id', type: 'uuid', nullable: true })
  deletedByFolderId!: string | null

  @Column({ name: 'tags', type: 'text', array: true, default: () => "'{}'" })
  tags!: string[]

  @Column({ name: 'encryption_version', type: 'smallint', nullable: true })
  encryptionVersion!: number | null

  @Column({ name: 'encryption_iv', type: 'varchar', length: 128, nullable: true })
  encryptionIv!: string | null

  @Column({ name: 'encryption_auth_tag', type: 'varchar', length: 128, nullable: true })
  encryptionAuthTag!: string | null

  @Column({ name: 'content_sha256', type: 'varchar', length: 64, nullable: true })
  contentSha256!: string | null

  @Column({ name: 'encrypted_sha256', type: 'varchar', length: 64, nullable: true })
  encryptedSha256!: string | null

  @Column({ name: 'current_version', type: 'integer', default: 1 })
  currentVersion!: number

  @Column({ name: 'current_version_user_id', type: 'uuid', nullable: true })
  currentVersionUserId!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null

  @ManyToOne(() => User, (user) => user.files, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'owner_id', foreignKeyConstraintName: 'FK_files_owner' })
  owner!: Relation<User>

  @ManyToOne(() => Folder, (folder) => folder.files, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'folder_id', foreignKeyConstraintName: 'FK_files_folder' })
  folderRef!: Relation<Folder | null>

  @OneToMany(() => FileShare, (fileShare) => fileShare.file)
  shares!: Relation<FileShare[]>

  @OneToMany(() => AuditLog, (auditLog) => auditLog.file)
  auditLogs!: Relation<AuditLog[]>

  @OneToMany(() => Backup, (backup) => backup.file)
  backups!: Relation<Backup[]>

  @OneToMany(() => FileVersion, (version) => version.file)
  versions!: Relation<FileVersion[]>
}
