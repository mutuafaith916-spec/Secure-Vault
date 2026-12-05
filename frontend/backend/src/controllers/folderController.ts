import type { Request, RequestHandler } from 'express'
import type { DataSource, EntityManager } from 'typeorm'
import { In } from 'typeorm'
import type { EnvironmentConfig } from '../config/environment.js'
import { AuditAction } from '../entities/AuditLog.js'
import { Backup, BackupStatus } from '../entities/Backup.js'
import { FileEntity } from '../entities/File.js'
import { Folder } from '../entities/Folder.js'
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js'
import {
  buildFolderPaths,
  getFolderPath,
  listOwnerFolders,
  lockOwnerFolderTree,
  rebuildOwnerFileFolderPaths,
  validateFolderName,
} from '../services/folderManagement.service.js'
import { prepareFileContent, recoverFileContent } from '../services/fileContent.service.js'
import {
  deleteEncryptedBackup,
  deleteEncryptedFile,
  readEncryptedFile,
  saveEncryptedBackup,
  saveEncryptedFile,
} from '../services/fileStorageService.js'
import { writeAuditLog } from '../services/auditLog.service.js'
import { scanAndRecordFileContent } from '../services/fileScanning.service.js'
import { assertStorageCapacity } from '../services/storageQuota.service.js'
import { HttpError } from '../types/http.js'
import { logger } from '../utils/logger.js'

function getUserId(request: Request): string {
  const userId = (request as AuthenticatedRequest).user?.id
  if (!userId) throw new HttpError(401, 'Please log in to continue.')
  return userId
}

function getRouteId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) {
    throw new HttpError(400, `A valid ${label} identifier is required.`)
  }
  return value
}

function parseParentId(value: unknown, defaultValue: string | null = null): string | null {
  if (value === undefined) return defaultValue
  if (value === null) return null
  if (typeof value !== 'string' || !value) {
    throw new HttpError(400, 'Choose a valid parent folder.')
  }
  return value
}

async function assertUniqueSibling(
  manager: EntityManager,
  ownerId: string,
  parentId: string | null,
  name: string,
  exceptId?: string,
): Promise<void> {
  const conflicts = await manager.query(
    `SELECT "id" FROM "folders"
     WHERE "owner_id" = $1
       AND "parent_id" IS NOT DISTINCT FROM $2::uuid
       AND lower("name") = lower($3)
       AND "deleted_at" IS NULL
       AND ($4::uuid IS NULL OR "id" <> $4::uuid)
     LIMIT 1`,
    [ownerId, parentId, name, exceptId ?? null],
  ) as Array<{ id: string }>
  if (conflicts.length > 0) {
    throw new HttpError(409, 'A folder with that name already exists in the destination.')
  }
}

function isUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if ('code' in error && error.code === '23505') return true
  return 'driverError' in error &&
    typeof error.driverError === 'object' &&
    error.driverError !== null &&
    'code' in error.driverError &&
    error.driverError.code === '23505'
}

function mapFolderPaths(folders: Folder[]): Map<string, string> {
  return buildFolderPaths(folders.map(({ id, name, parentId }) => ({ id, name, parentId })))
}

export function createListFoldersController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const ownerId = getUserId(request)
    const folders = await listOwnerFolders(dataSource.manager, ownerId)
    const paths = mapFolderPaths(folders)
    const filesByFolder = await dataSource.query(
      `SELECT "folder_id", count(*)::integer AS "file_count"
       FROM "files"
       WHERE "owner_id" = $1 AND "deleted_at" IS NULL AND "folder_id" IS NOT NULL
       GROUP BY "folder_id"`,
      [ownerId],
    ) as Array<{ folder_id: string; file_count: number }>
    const childCounts = new Map<string, number>()
    for (const folder of folders) {
      if (folder.parentId) childCounts.set(folder.parentId, (childCounts.get(folder.parentId) ?? 0) + 1)
    }
    const fileCounts = new Map(filesByFolder.map((row) => [row.folder_id, row.file_count]))
    response.status(200).json({
      success: true,
      folders: folders.map((folder) => ({
        id: folder.id,
        name: folder.name,
        parentId: folder.parentId,
        path: paths.get(folder.id) ?? folder.name,
        createdAt: folder.createdAt,
        updatedAt: folder.updatedAt,
        childCount: childCounts.get(folder.id) ?? 0,
        fileCount: fileCounts.get(folder.id) ?? 0,
      })),
    })
  }
}

export function createCreateFolderController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const ownerId = getUserId(request)
    const body = request.body as Record<string, unknown> | null
    const name = validateFolderName(body?.name)
    const parentId = parseParentId(body?.parentId)
    try {
      const folder = await dataSource.transaction(async (manager) => {
        await lockOwnerFolderTree(manager, ownerId)
        const path = await getFolderPath(manager, ownerId, parentId)
        if ((path ? `${path}/${name}` : name).length > 512) {
          throw new HttpError(400, 'The folder path cannot exceed 512 characters.')
        }
        await assertUniqueSibling(manager, ownerId, parentId, name)
        const folders = manager.getRepository(Folder)
        const saved = await folders.save(folders.create({ ownerId, parentId, name }))
        await writeAuditLog(
          manager,
          request,
          AuditAction.FOLDER_CREATED,
          ownerId,
          null,
          environment,
          { folderId: saved.id, parentId, name },
        )
        return saved
      })
      response.status(201).json({
        success: true,
        message: 'Folder created.',
        folder: { id: folder.id, name: folder.name, parentId: folder.parentId },
      })
    } catch (error) {
      if (isUniqueViolation(error)) throw new HttpError(409, 'A folder with that name already exists in the destination.')
      throw error
    }
  }
}

export function createUpdateFolderController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const ownerId = getUserId(request)
    const folderId = getRouteId(request.params.id, 'folder')
    const body = request.body as Record<string, unknown> | null
    const name = body?.name === undefined ? undefined : validateFolderName(body.name)
    const parentId = body?.parentId === undefined ? undefined : parseParentId(body.parentId)
    if (name === undefined && parentId === undefined) {
      throw new HttpError(400, 'Provide a new folder name or parent folder.')
    }

    try {
      const folder = await dataSource.transaction(async (manager) => {
        await lockOwnerFolderTree(manager, ownerId)
        const folders = manager.getRepository(Folder)
        const current = await folders.findOneBy({ id: folderId, ownerId })
        if (!current) throw new HttpError(404, 'The folder could not be found.')
        const activeFolders = await listOwnerFolders(manager, ownerId)
        const nextParentId = parentId === undefined ? current.parentId : parentId
        const nextName = name ?? current.name
        if (nextParentId) {
          const targetParent = activeFolders.find((candidate) => candidate.id === nextParentId)
          if (!targetParent) throw new HttpError(404, 'The destination folder could not be found.')
        }
        await assertUniqueSibling(manager, ownerId, nextParentId, nextName, current.id)
        const candidateFolders = activeFolders.map((candidate) =>
          candidate.id === current.id
            ? { ...candidate, name: nextName, parentId: nextParentId }
            : candidate,
        )
        const paths = buildFolderPaths(candidateFolders)
        const newPath = paths.get(current.id)
        if (!newPath) throw new HttpError(409, 'The folder hierarchy is invalid.')
        await folders.update(
          { id: current.id, ownerId },
          { name: nextName, parentId: nextParentId, updatedAt: new Date() },
        )
        if (name !== undefined && name !== current.name) {
          await writeAuditLog(
            manager,
            request,
            AuditAction.FOLDER_RENAMED,
            ownerId,
            null,
            environment,
            { folderId, previousName: current.name, name: nextName },
          )
        }
        if (parentId !== undefined && parentId !== current.parentId) {
          await writeAuditLog(
            manager,
            request,
            AuditAction.FOLDER_MOVED,
            ownerId,
            null,
            environment,
            { folderId, previousParentId: current.parentId, parentId: nextParentId },
          )
        }
        await rebuildOwnerFileFolderPaths(manager, ownerId)
        return { ...current, name: nextName, parentId: nextParentId, path: newPath }
      })
      response.status(200).json({ success: true, message: 'Folder updated.', folder })
    } catch (error) {
      if (isUniqueViolation(error)) throw new HttpError(409, 'A folder with that name already exists in the destination.')
      throw error
    }
  }
}

export function createDeleteFolderController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const ownerId = getUserId(request)
    const folderId = getRouteId(request.params.id, 'folder')
    await dataSource.transaction(async (manager) => {
      await lockOwnerFolderTree(manager, ownerId)
      const folder = await manager.getRepository(Folder).findOneBy({ id: folderId, ownerId })
      if (!folder) throw new HttpError(404, 'The folder could not be found.')
      const deletedAt = new Date()
      const descendants = await manager.query(
        `WITH RECURSIVE subtree("id") AS (
           SELECT "id" FROM "folders"
           WHERE "id" = $1 AND "owner_id" = $2 AND "deleted_at" IS NULL
           UNION
           SELECT child."id" FROM "folders" child
           JOIN subtree parent ON child."parent_id" = parent."id"
           WHERE child."owner_id" = $2 AND child."deleted_at" IS NULL
         )
         SELECT "id" FROM subtree`,
        [folderId, ownerId],
      ) as Array<{ id: string }>
      const ids = descendants.map((entry) => entry.id)
      if (ids.length === 0) throw new HttpError(404, 'The folder could not be found.')
      await manager.query(
        `UPDATE "folders"
         SET "deleted_at" = $1, "deleted_by_folder_id" = $2, "updated_at" = $1
         WHERE "id" = ANY($3::uuid[]) AND "owner_id" = $4`,
        [deletedAt, folderId, ids, ownerId],
      )
      await manager.query(
        `UPDATE "files"
         SET "deleted_at" = $1, "deleted_by_folder_id" = $2, "updated_at" = $1
         WHERE "owner_id" = $3 AND "folder_id" = ANY($4::uuid[]) AND "deleted_at" IS NULL`,
        [deletedAt, folderId, ownerId, ids],
      )
      await writeAuditLog(
        manager,
        request,
        AuditAction.FOLDER_DELETED,
        ownerId,
        null,
        environment,
        { folderId, name: folder.name, folderCount: ids.length },
      )
    })
    response.status(200).json({
      success: true,
      message: 'Folder and its contents moved to Recently deleted for 30 days.',
    })
  }
}

export function createListDeletedFoldersController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const ownerId = getUserId(request)
    const allFolders = await dataSource.getRepository(Folder).find({
      withDeleted: true,
      where: { ownerId },
      select: {
        id: true,
        ownerId: true,
        parentId: true,
        deletedByFolderId: true,
        name: true,
        deletedAt: true,
      },
    })
    const foldersById = new Map(allFolders.map((folder) => [folder.id, folder]))
    const roots = allFolders.filter((folder) =>
      folder.deletedAt && folder.deletedByFolderId === folder.id,
    )
    const deletedFiles = roots.length > 0
      ? await dataSource.getRepository(FileEntity).find({
        withDeleted: true,
        where: { ownerId, deletedByFolderId: In(roots.map((folder) => folder.id)) },
        select: { id: true, deletedByFolderId: true },
      })
      : []
    const fileCounts = new Map<string, number>()
    for (const file of deletedFiles) {
      const rootId = file.deletedByFolderId
      if (rootId) fileCounts.set(rootId, (fileCounts.get(rootId) ?? 0) + 1)
    }
    response.status(200).json({
      success: true,
      deletedFolders: roots.map((folder) => ({
        id: folder.id,
        name: folder.name,
        parentId: folder.parentId,
        parentName: folder.parentId ? foldersById.get(folder.parentId)?.name ?? null : null,
        deletedAt: folder.deletedAt,
        fileCount: fileCounts.get(folder.id) ?? 0,
        folderCount: allFolders.filter((candidate) => candidate.deletedByFolderId === folder.id).length,
      })),
    })
  }
}

export function createRestoreFolderController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const ownerId = getUserId(request)
    const folderId = getRouteId(request.params.id, 'folder')
    await dataSource.transaction(async (manager) => {
      await lockOwnerFolderTree(manager, ownerId)
      const foldersRepository = manager.getRepository(Folder)
      const folder = await foldersRepository.findOne({
        withDeleted: true,
        where: { id: folderId, ownerId },
      })
      if (!folder || !folder.deletedAt || folder.deletedByFolderId !== folder.id) {
        throw new HttpError(404, 'The deleted folder could not be found.')
      }
      const allFolders = await foldersRepository.find({ withDeleted: true, where: { ownerId } })
      const restoredIds = new Set(
        allFolders
          .filter((candidate) => candidate.deletedAt && candidate.deletedByFolderId === folderId)
          .map((candidate) => candidate.id),
      )
      if (folder.parentId && !restoredIds.has(folder.parentId)) {
        const activeParent = allFolders.find((candidate) => candidate.id === folder.parentId && !candidate.deletedAt)
        if (!activeParent) throw new HttpError(409, 'Restore the parent folder before restoring this folder.')
      }
      const conflicts = allFolders.some((candidate) =>
        !candidate.deletedAt &&
        !restoredIds.has(candidate.id) &&
        candidate.parentId === folder.parentId &&
        candidate.name.toLowerCase() === folder.name.toLowerCase(),
      )
      if (conflicts) {
        throw new HttpError(409, 'A folder with this name now exists in its original location. Rename or move that folder first.')
      }
      const candidates = allFolders.map((candidate) =>
        restoredIds.has(candidate.id)
          ? { ...candidate, deletedAt: null, deletedByFolderId: null }
          : candidate,
      )
      mapFolderPaths(candidates.filter((candidate) => !candidate.deletedAt))
      await manager.query(
        `UPDATE "folders"
         SET "deleted_at" = NULL, "deleted_by_folder_id" = NULL, "updated_at" = now()
         WHERE "owner_id" = $1 AND "deleted_by_folder_id" = $2 AND "deleted_at" IS NOT NULL`,
        [ownerId, folderId],
      )
      await manager.query(
        `UPDATE "files"
         SET "deleted_at" = NULL, "deleted_by_folder_id" = NULL, "updated_at" = now()
         WHERE "owner_id" = $1 AND "deleted_by_folder_id" = $2 AND "deleted_at" IS NOT NULL`,
        [ownerId, folderId],
      )
      await rebuildOwnerFileFolderPaths(manager, ownerId)
      await writeAuditLog(
        manager,
        request,
        AuditAction.FOLDER_RESTORED,
        ownerId,
        null,
        environment,
        { folderId, name: folder.name, folderCount: restoredIds.size },
      )
    })
    response.status(200).json({ success: true, message: 'Folder and its contents restored.' })
  }
}

export function createMoveFileController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const ownerId = getUserId(request)
    const fileId = getRouteId(request.params.id, 'file')
    const body = request.body as Record<string, unknown> | null
    const folderId = parseParentId(body?.folderId)
    await dataSource.transaction(async (manager) => {
      await lockOwnerFolderTree(manager, ownerId)
      const file = await manager.getRepository(FileEntity).findOneBy({ id: fileId, ownerId })
      if (!file) throw new HttpError(404, 'The file could not be found.')
      const folderPath = folderId ? await getFolderPath(manager, ownerId, folderId) : ''
      await manager.getRepository(FileEntity).update(
        { id: file.id, ownerId },
        { folderId, folder: folderPath, updatedAt: new Date() },
      )
      await writeAuditLog(
        manager,
        request,
        AuditAction.FILE_MOVED,
        ownerId,
        file.id,
        environment,
        { previousFolderId: file.folderId, folderId },
      )
    })
    response.status(200).json({ success: true, message: 'File moved.' })
  }
}

function getCopyName(originalName: string): string {
  const extensionIndex = originalName.lastIndexOf('.')
  const hasExtension = extensionIndex > 0
  const extension = hasExtension ? originalName.slice(extensionIndex) : ''
  const base = hasExtension ? originalName.slice(0, extensionIndex) : originalName
  const suffix = ' (copy)'
  return `${base.slice(0, 1024 - suffix.length - extension.length)}${suffix}${extension}`
}

export function createCopyFileController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const ownerId = getUserId(request)
    const fileId = getRouteId(request.params.id, 'file')
    const body = request.body as Record<string, unknown> | null
    const folderId = parseParentId(body?.folderId)
    const source = await dataSource.getRepository(FileEntity).findOneBy({ id: fileId, ownerId })
    if (!source) throw new HttpError(404, 'The file could not be found.')
    if (folderId && !(await dataSource.getRepository(Folder).findOneBy({ id: folderId, ownerId }))) {
      throw new HttpError(404, 'The destination folder could not be found.')
    }
    const sourceStoredData = await readEncryptedFile(source.storedName, environment)
    const content = recoverFileContent(sourceStoredData, source, environment, source.classification)
    await scanAndRecordFileContent(dataSource, request, ownerId, source.id, content, environment)
    const prepared = prepareFileContent(content, source.classification, environment)
    const stored = await saveEncryptedFile(prepared.storageData, environment)
    let backupPath: string | undefined
    try {
      backupPath = await saveEncryptedBackup(prepared.storageData, environment)
      const copy = await dataSource.transaction(async (manager) => {
        await lockOwnerFolderTree(manager, ownerId)
        await assertStorageCapacity(manager, ownerId, content.length)
        const currentSource = await manager.getRepository(FileEntity).findOne({
          where: { id: source.id, ownerId },
          lock: { mode: 'pessimistic_write' },
        })
        if (
          !currentSource ||
          currentSource.storedName !== source.storedName ||
          currentSource.currentVersion !== source.currentVersion ||
          currentSource.updatedAt.getTime() !== source.updatedAt.getTime()
        ) {
          throw new HttpError(409, 'The source file changed before the copy completed. Retry the operation.')
        }
        const folderPath = folderId ? await getFolderPath(manager, ownerId, folderId) : ''
        const repository = manager.getRepository(FileEntity)
        const copiedFile = await repository.save(repository.create({
          ownerId,
          originalName: getCopyName(source.originalName),
          storedName: stored.storedName,
          filePath: stored.filePath,
          fileSize: String(content.length),
          mimeType: source.mimeType,
          classification: source.classification,
          folder: folderPath,
          folderId,
          tags: [...source.tags],
          encryptionVersion: prepared.encryptionVersion,
          encryptionIv: prepared.encryptionIv,
          encryptionAuthTag: prepared.encryptionAuthTag,
          contentSha256: prepared.hashes.contentSha256,
          encryptedSha256: prepared.hashes.encryptedSha256,
          currentVersion: 1,
          currentVersionUserId: ownerId,
        }))
        const backups = manager.getRepository(Backup)
        await backups.save(backups.create({
          fileId: copiedFile.id,
          backupPath,
          status: BackupStatus.COMPLETED,
          encryptionVersion: prepared.encryptionVersion,
          encryptionIv: prepared.encryptionIv,
          encryptionAuthTag: prepared.encryptionAuthTag,
          contentSha256: prepared.hashes.contentSha256,
          encryptedSha256: prepared.hashes.encryptedSha256,
        }))
        await writeAuditLog(
          manager,
          request,
          AuditAction.BACKUP_CREATED,
          ownerId,
          copiedFile.id,
          environment,
        )
        await writeAuditLog(
          manager,
          request,
          AuditAction.FILE_INTEGRITY_CHECKED,
          ownerId,
          copiedFile.id,
          environment,
          {
            integrityResult: 'PASSED',
            verificationStep: source.classification === 'STANDARD'
              ? 'file-copy-content-hash'
              : 'file-copy-encryption-round-trip',
            legacyBaselineEstablished: !source.encryptedSha256 || !source.contentSha256,
          },
        )
        await writeAuditLog(
          manager,
          request,
          AuditAction.FILE_COPIED,
          ownerId,
          copiedFile.id,
          environment,
          { sourceFileId: source.id, originalName: source.originalName },
        )
        return copiedFile
      })
      response.status(201).json({
        success: true,
        message: source.classification === 'STANDARD'
          ? 'A standard file copy was created without encryption.'
          : 'An independently encrypted copy was created.',
        file: { id: copy.id, originalName: copy.originalName, folderId: copy.folderId },
      })
    } catch (error) {
      const cleanup = await Promise.allSettled([
        deleteEncryptedFile(stored.storedName, environment),
        ...(backupPath ? [deleteEncryptedBackup(backupPath, environment)] : []),
      ])
      if (cleanup.some((result) => result.status === 'rejected')) {
        logger.error(
          { event: 'file.copy_cleanup_failed', sourceFileId: source.id },
          'Copied encrypted data could not be fully cleaned up after a copy failure',
        )
      }
      throw error
    }
  }
}
