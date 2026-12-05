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
import { FileEntity } from './File.js'
import { User } from './User.js'

@Entity({ name: 'folders' })
@Index('IDX_folders_owner_parent', ['ownerId', 'parentId'])
export class Folder {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'owner_id', type: 'uuid' })
  ownerId!: string

  @Column({ name: 'parent_id', type: 'uuid', nullable: true })
  parentId!: string | null

  @Column({ name: 'deleted_by_folder_id', type: 'uuid', nullable: true })
  deletedByFolderId!: string | null

  @Column({ type: 'varchar', length: 512 })
  name!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null

  @ManyToOne(() => User, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'owner_id', foreignKeyConstraintName: 'FK_folders_owner' })
  owner!: Relation<User>

  @ManyToOne(() => Folder, (folder) => folder.children, { nullable: true, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'parent_id', foreignKeyConstraintName: 'FK_folders_parent' })
  parent!: Relation<Folder | null>

  @OneToMany(() => Folder, (folder) => folder.parent)
  children!: Relation<Folder[]>

  @OneToMany(() => FileEntity, (file) => file.folderRef)
  files!: Relation<FileEntity[]>
}
