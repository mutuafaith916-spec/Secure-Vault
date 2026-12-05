import type { Request, RequestHandler } from 'express'
import type { DataSource } from 'typeorm'
import { Brackets, In, IsNull, MoreThan, Not } from 'typeorm'
import { AuditAction } from '../entities/AuditLog.js'
import { Backup, BackupStatus } from '../entities/Backup.js'
import { FileEntity } from '../entities/File.js'
import { Folder } from '../entities/Folder.js'
import { FileShare } from '../entities/FileShare.js'
import { assertStorageCapacity } from '../services/storageQuota.service.js'
import type { EnvironmentConfig } from '../config/environment.js'
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js'
import {
  deleteEncryptedBackup,
  deleteEncryptedFile,
  readEncryptedBackup,
  readEncryptedFile,
  saveEncryptedBackup,
  saveEncryptedFile,
} from '../services/fileStorageService.js'
import { writeAuditLog } from '../services/auditLog.service.js'
import { calculateFileIntegrityHashes } from '../services/fileIntegrity.js'
import { prepareFileContent, recoverFileContent } from '../services/fileContent.service.js'
import { scanAndRecordFileContent } from '../services/fileScanning.service.js'
import { validateUploadFile } from '../services/uploadValidation.js'
import { maximumUploadBytes } from '../config/security.js'
import { HttpError } from '../types/http.js'
import { logger } from '../utils/logger.js'
import { consumeStepUpAuthorization } from '../services/stepUpAuth.service.js'
import { getFolderPath, lockOwnerFolderTree } from '../services/folderManagement.service.js'

const encryptionVersion = 1
const maximumUploadBase64Characters = Math.ceil(maximumUploadBytes / 3) * 4
const base64Pattern = /^[A-Za-z0-9+/]*={0,2}$/

async function writeIntegrityAudit(
  dataSource: DataSource,
  request: Request,
  userId: string,
  fileId: string,
  environment: EnvironmentConfig,
  integrityResult: 'PASSED' | 'FAILED',
  verificationStep: string,
  legacyBaselineEstablished = false,
): Promise<void> {
  await dataSource.transaction((manager) =>
    writeAuditLog(
      manager,
      request,
      AuditAction.FILE_INTEGRITY_CHECKED,
      userId,
      fileId,
      environment,
      { integrityResult, verificationStep, legacyBaselineEstablished },
    ),
  )
}

interface UploadBody {
  originalName: string
  mimeType: string
  contentBase64: string
  classification: FileEntity['classification']
  folderId: string | null
  tags: string[]
}

function getUserId(request: Request): string {
  const userId = (request as AuthenticatedRequest).user?.id
  if (!userId) {
    throw new HttpError(401, 'Please log in to continue.')
  }
  return userId
}

function parseUploadBody(body: unknown): UploadBody {
  if (typeof body !== 'object' || body === null) {
    throw new HttpError(400, 'Provide a file name, MIME type, and base64-encoded file content.')
  }

  const { originalName, mimeType, contentBase64, classification, folderId, tags } = body as Record<string, unknown>
  if (
    typeof originalName !== 'string' ||
    typeof mimeType !== 'string' ||
    typeof contentBase64 !== 'string'
  ) {
    throw new HttpError(400, 'Provide a file name, MIME type, and base64-encoded file content.')
  }
  const validClassification = classification === undefined || classification === 'STANDARD' ||
    classification === 'CONFIDENTIAL' || classification === 'HIGHLY_CONFIDENTIAL'
  if (!validClassification) {
    throw new HttpError(400, 'Choose a supported file classification.')
  }
  if (
    (folderId !== undefined && folderId !== null && (typeof folderId !== 'string' || !folderId)) ||
    (tags !== undefined && (
      !Array.isArray(tags) ||
      tags.length > 20 ||
      tags.some((tag) => typeof tag !== 'string' || !tag.trim() || tag.trim().length > 40 ||
        /[\u0000-\u001f]/.test(tag))
    ))
  ) {
    throw new HttpError(400, 'Folder or tags metadata is invalid.')
  }
  const normalizedTags = new Map<string, string>()
  for (const tag of (tags as string[] | undefined) ?? []) {
    const trimmedTag = tag.trim()
    const key = trimmedTag.toLowerCase()
    if (!normalizedTags.has(key)) normalizedTags.set(key, trimmedTag)
  }

  const safeName = originalName.trim()
  if (
    !safeName ||
    safeName.length > 1024 ||
    /[\/\\\0]/.test(safeName)
  ) {
    throw new HttpError(400, 'The file name is invalid.')
  }
  if (!mimeType.trim() || mimeType.length > 255) {
    throw new HttpError(400, 'The file MIME type is invalid.')
  }
  if (
    !contentBase64 ||
    contentBase64.length > maximumUploadBase64Characters ||
    contentBase64.length % 4 !== 0 ||
    !base64Pattern.test(contentBase64)
  ) {
    throw new HttpError(400, 'The file content must be valid base64 data.')
  }
  const decoded = Buffer.from(contentBase64, 'base64')
  if (
    decoded.toString('base64') !== contentBase64 ||
    decoded.length === 0 ||
    decoded.length > maximumUploadBytes
  ) {
    throw new HttpError(400, 'The file content must be valid base64 data and no larger than 5 MB.')
  }
  validateUploadFile(safeName, mimeType.trim(), decoded)

  return {
    originalName: safeName,
    mimeType: mimeType.trim(),
    contentBase64,
    classification: (classification ?? 'STANDARD') as FileEntity['classification'],
    folderId: (folderId as string | null | undefined) ?? null,
    tags: [...normalizedTags.values()],
  }
}

export function createFileUploadController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const userId = getUserId(request)
    const { originalName, mimeType, contentBase64, classification, folderId, tags } = parseUploadBody(request.body)
    if (folderId) await getFolderPath(dataSource.manager, userId, folderId)
    const fileData = Buffer.from(contentBase64, 'base64')
    await scanAndRecordFileContent(dataSource, request, userId, null, fileData, environment)
    const prepared = prepareFileContent(fileData, classification, environment)
    const storedFile = await saveEncryptedFile(prepared.storageData, environment)
    let backupPath: string | undefined

    try {
      backupPath = await saveEncryptedBackup(prepared.storageData, environment)
      const file = await dataSource.transaction(async (manager) => {
        await lockOwnerFolderTree(manager, userId)
        await assertStorageCapacity(manager, userId, fileData.length)
        const verifiedFolderPath = folderId
          ? await getFolderPath(manager, userId, folderId)
          : ''
        const fileRecord = manager.getRepository(FileEntity).create({
          ownerId: userId,
          currentVersion: 1,
          currentVersionUserId: userId,
          originalName,
          storedName: storedFile.storedName,
          filePath: storedFile.filePath,
          fileSize: String(fileData.length),
          mimeType,
          classification,
          folder: verifiedFolderPath,
          folderId,
          deletedByFolderId: null,
          tags,
          encryptionVersion: prepared.encryptionVersion,
          encryptionIv: prepared.encryptionIv,
          encryptionAuthTag: prepared.encryptionAuthTag,
          contentSha256: prepared.hashes.contentSha256,
          encryptedSha256: prepared.hashes.encryptedSha256,
        })
        const savedFile = await manager.getRepository(FileEntity).save(fileRecord)
        await manager.getRepository(Backup).save(manager.getRepository(Backup).create({
          fileId: savedFile.id,
          backupPath,
          status: BackupStatus.COMPLETED,
          encryptionVersion: prepared.encryptionVersion,
          encryptionIv: prepared.encryptionIv,
          encryptionAuthTag: prepared.encryptionAuthTag,
          contentSha256: prepared.hashes.contentSha256,
          encryptedSha256: prepared.hashes.encryptedSha256,
        }))
        await writeAuditLog(manager, request, AuditAction.FILE_UPLOADED, userId, savedFile.id)
        await writeAuditLog(manager, request, AuditAction.BACKUP_CREATED, userId, savedFile.id)
        await writeAuditLog(
          manager,
          request,
          AuditAction.FILE_INTEGRITY_CHECKED,
          userId,
          savedFile.id,
          environment,
          {
            integrityResult: 'PASSED',
            verificationStep: classification === 'STANDARD'
              ? 'standard-content-hash'
              : 'upload-encryption-round-trip',
            legacyBaselineEstablished: false,
          },
        )
        return savedFile
      })

      response.status(201).json({
        success: true,
        message: classification === 'STANDARD'
          ? 'Standard file uploaded without encryption.'
          : 'Confidential file uploaded and encrypted successfully.',
        file: {
          id: file.id,
          originalName: file.originalName,
          fileSize: file.fileSize,
          mimeType: file.mimeType,
          classification: file.classification,
          currentVersion: file.currentVersion,
          folder: file.folder,
          folderId: file.folderId,
          tags: file.tags,
          createdAt: file.createdAt,
        },
      })
    } catch (error) {
      const cleanup = await Promise.allSettled([
        deleteEncryptedFile(storedFile.storedName, environment),
        ...(backupPath ? [deleteEncryptedBackup(backupPath, environment)] : []),
      ])
      const cleanupFailures = cleanup.filter((result) => result.status === 'rejected')
      if (cleanupFailures.length > 0) {
        logger.error(
          { event: 'file.upload_cleanup_failed', cleanupFailureCount: cleanupFailures.length },
          'Stored file data could not be fully cleaned up after an upload failure',
        )
      }
      throw error
    }
  }
}

export function createListFilesController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const userId = getUserId(request)
    const fileSelection = {
      id: true,
      originalName: true,
      fileSize: true,
      mimeType: true,
      createdAt: true,
      updatedAt: true,
      classification: true,
      folder: true,
      folderId: true,
      tags: true,
      currentVersion: true,
      ownerId: true,
      owner: { id: true, fullName: true, email: true },
    }
    const ownedFiles = await dataSource.getRepository(FileEntity).find({
      where: { ownerId: userId },
      order: { createdAt: 'DESC' },
      select: fileSelection,
      relations: { owner: true },
    })
    const now = new Date()
    const sharedFiles = await dataSource.getRepository(FileShare).find({
      where: [
        { sharedWith: userId, expiresAt: IsNull(), file: { deletedAt: IsNull() } },
        { sharedWith: userId, expiresAt: MoreThan(now), file: { deletedAt: IsNull() } },
      ],
      relations: { file: { owner: true } },
      select: {
        permission: true,
        file: fileSelection,
      },
    })

    const files = [
      ...ownedFiles.map((file) => ({ ...file, access: 'OWNER' as const, permission: 'DOWNLOAD' as const })),
      ...sharedFiles.filter((share) => share.file).map((share) => ({
        ...share.file,
        folder: '',
        folderId: null,
        tags: [],
        access: 'SHARED' as const,
        permission: share.permission,
      })),
    ].sort((first, second) => second.createdAt.getTime() - first.createdAt.getTime())

    if (files.length > 0) {
      await dataSource.transaction(async (manager) => {
        for (const file of files) {
          await writeAuditLog(manager, request, AuditAction.FILE_VIEWED, userId, file.id)
        }
      })
    }

    response.status(200).json({ success: true, files })
  }
}

export function createDownloadFileController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const authenticatedRequest = request as AuthenticatedRequest
    const user = authenticatedRequest.user
    const fileId = request.params.id
    if (!user) {
      throw new HttpError(401, 'Please log in to download files.')
    }

    if (typeof fileId !== 'string' || !fileId) {
      throw new HttpError(400, 'A valid file identifier is required.')
    }

    const now = new Date()
    const file = await dataSource.getRepository(FileEntity)
      .createQueryBuilder('file')
      .where('file.id = :fileId', { fileId })
      .andWhere(new Brackets((query) => {
        query
          .where('file.ownerId = :userId')
          .orWhere(`EXISTS (
            SELECT 1
            FROM "file_shares" "share"
            WHERE "share"."file_id" = "file"."id"
              AND "share"."shared_with" = :userId
              AND "share"."shared_by" = "file"."owner_id"
              AND "share"."permission" = :downloadPermission
              AND ("share"."expires_at" IS NULL OR "share"."expires_at" > :now)
          )`)
      }))
      .setParameters({
        userId: user.id,
        downloadPermission: 'DOWNLOAD',
        now,
      })
      .getOne()
    if (!file) {
      await dataSource.transaction((manager) =>
        writeAuditLog(
          manager,
          request,
          AuditAction.UNAUTHORIZED_ACCESS,
          user.id,
          null,
          environment,
          { attemptedFileId: fileId.slice(0, 128) },
        ),
      )
      throw new HttpError(404, 'The file could not be found.')
    }

    if (file.classification === 'CONFIDENTIAL' || file.classification === 'HIGHLY_CONFIDENTIAL') {
      const action = file.classification === 'HIGHLY_CONFIDENTIAL'
        ? 'DOWNLOAD_HIGHLY_CONFIDENTIAL'
        : 'DOWNLOAD_CONFIDENTIAL'
      await dataSource.transaction((manager) =>
        consumeStepUpAuthorization(
          manager,
          environment,
          user.id,
          request.get('x-reauthentication-token'),
          action,
          file.id,
        ),
      )
    }

    const requestedFormat = typeof request.query.format === 'string'
      ? request.query.format.toLowerCase()
      : file.classification === 'STANDARD' ? 'original' : 'encrypted'
    if (!['encrypted', 'original', 'plaintext', 'decrypted'].includes(requestedFormat)) {
      throw new HttpError(400, 'The download format must be encrypted or original.')
    }
    if (requestedFormat === 'encrypted' && file.encryptionVersion === null) {
      throw new HttpError(409, 'Standard files are stored without encryption.')
    }
    if (
      (requestedFormat === 'plaintext' || requestedFormat === 'decrypted') &&
      file.classification === 'STANDARD'
    ) {
      throw new HttpError(403, 'Standard files are not encrypted and cannot be decrypted.')
    }
    if (requestedFormat === 'original' && file.classification !== 'STANDARD') {
      throw new HttpError(400, 'Choose encrypted or decrypted for confidential files.')
    }

    const storedData = await readEncryptedFile(file.storedName, environment)
    let originalData: Buffer
    try {
      originalData = recoverFileContent(storedData, file, environment, file.classification)
    } catch (error) {
      await writeIntegrityAudit(
        dataSource,
        request,
        user.id,
        file.id,
        environment,
        'FAILED',
        file.encryptionVersion === null
          ? 'stored-content-integrity'
          : 'stored-content-authentication-and-integrity',
      )
      throw error
    }
    const integrityHashes = calculateFileIntegrityHashes(originalData, storedData)
    await dataSource.transaction(async (manager) => {
      const files = manager.getRepository(FileEntity)
      if (!file.encryptedSha256) {
        await files.update(
          { id: file.id, encryptedSha256: IsNull() },
          { encryptedSha256: integrityHashes.encryptedSha256 },
        )
      }
      if (!file.contentSha256) {
        await files.update(
          { id: file.id, contentSha256: IsNull() },
          { contentSha256: integrityHashes.contentSha256 },
        )
      }
      await writeAuditLog(
        manager,
        request,
        AuditAction.FILE_INTEGRITY_CHECKED,
        user.id,
        file.id,
        environment,
        {
          integrityResult: 'PASSED',
          verificationStep: file.encryptionVersion === null
            ? 'stored-content-sha256,content-sha256'
            : 'stored-content-sha256,aes-256-gcm,content-sha256',
          legacyBaselineEstablished: !file.encryptedSha256 || !file.contentSha256,
        },
      )
      await writeAuditLog(manager, request, AuditAction.FILE_DOWNLOADED, user.id, file.id, environment)
    })

    const safeName = file.originalName
      .replace(/[\r\n"]/g, '_')
      .replace(/[\\/]/g, '_')

    if (requestedFormat === 'plaintext' || requestedFormat === 'decrypted' || requestedFormat === 'original') {
      response.status(200)
      response.setHeader('Content-Type', file.mimeType || 'application/octet-stream')
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeName}"`,
      )
      response.setHeader('Content-Length', String(originalData.length))
      response.send(originalData)
      return
    }

    response.status(200)
    response.setHeader('Content-Type', 'application/octet-stream')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${safeName}.enc"`,
    )
    response.setHeader('Content-Length', String(storedData.length))
    response.send(storedData)
  }
}

export function createDeleteFileController(dataSource: DataSource, environment: EnvironmentConfig): RequestHandler {
  return async (request, response) => {
    const userId = getUserId(request)
    const fileId = request.params.id
    if (typeof fileId !== 'string' || !fileId) {
      throw new HttpError(400, 'A file identifier is required.')
    }

    const file = await dataSource.transaction(async (manager) => {
      await lockOwnerFolderTree(manager, userId)
      const files = manager.getRepository(FileEntity)
      const ownedFile = await files.findOneBy({ id: fileId, ownerId: userId })
      if (!ownedFile) {
        throw new HttpError(404, 'The requested file could not be found.')
      }

      await files.softDelete({ id: ownedFile.id, ownerId: userId })
      await writeAuditLog(manager, request, AuditAction.FILE_DELETED, userId, ownedFile.id)
      return ownedFile
    })

    await deleteEncryptedFile(file.storedName, environment)
    response.status(200).json({
      success: true,
      message: 'File deleted successfully.',
    })
  }
}

export function createListFileBackupsController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const userId = getUserId(request)
    const fileId = request.params.id
    if (typeof fileId !== 'string' || !fileId) {
      throw new HttpError(400, 'A valid file identifier is required.')
    }

    const file = await dataSource.getRepository(FileEntity).findOneBy({ id: fileId, ownerId: userId })
    if (!file) {
      throw new HttpError(404, 'The file could not be found.')
    }
    const backups = await dataSource.getRepository(Backup).find({
      where: { fileId, status: BackupStatus.COMPLETED },
      order: { createdAt: 'DESC' },
      select: { id: true, status: true, createdAt: true },
    })
    response.status(200).json({
      success: true,
      backups: backups.map(({ id, status, createdAt }) => ({ id, status, createdAt })),
    })
  }
}

export function createListDeletedFilesController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const userId = getUserId(request)
    const deletedFiles = await dataSource.getRepository(FileEntity).find({
      withDeleted: true,
      where: { ownerId: userId, deletedAt: Not(IsNull()) },
      order: { deletedAt: 'DESC' },
      select: {
        id: true,
        originalName: true,
        fileSize: true,
        deletedAt: true,
        deletedByFolderId: true,
        folderId: true,
      },
    })
    const fileIds = deletedFiles.map((file) => file.id)
    const deletedFolderIds = [...new Set(
      deletedFiles.map((file) => file.folderId).filter((folderId): folderId is string => Boolean(folderId)),
    )]
    const deletedFolderRows = deletedFolderIds.length > 0
      ? await dataSource.getRepository(Folder).find({
        withDeleted: true,
        where: { id: In(deletedFolderIds), deletedAt: Not(IsNull()) },
        select: { id: true },
      })
      : []
    const deletedFolderIdSet = new Set(deletedFolderRows.map((folder) => folder.id))
    const backups = fileIds.length > 0
      ? await dataSource.getRepository(Backup).find({
        where: { fileId: In(fileIds), status: BackupStatus.COMPLETED },
        order: { createdAt: 'DESC' },
        select: { id: true, fileId: true, createdAt: true },
      })
      : []
    const latestBackupByFile = new Map<string, Backup>()
    for (const backup of backups) {
      if (!latestBackupByFile.has(backup.fileId)) {
        latestBackupByFile.set(backup.fileId, backup)
      }
    }

    response.status(200).json({
      success: true,
      deletedFiles: deletedFiles.map((file) => ({
        id: file.id,
        originalName: file.originalName,
        fileSize: file.fileSize,
        deletedAt: file.deletedAt,
        deletedByFolderId: file.deletedByFolderId,
        folderDeleted: Boolean(file.folderId && deletedFolderIdSet.has(file.folderId)),
        backupId: latestBackupByFile.get(file.id)?.id ?? null,
      })),
    })
  }
}

export function createRestoreFileBackupController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const userId = getUserId(request)
    const fileId = request.params.id
    const backupId = request.params.backupId
    if (typeof fileId !== 'string' || !fileId || typeof backupId !== 'string' || !backupId) {
      throw new HttpError(400, 'A valid file and backup identifier are required.')
    }

    const file = await dataSource.getRepository(FileEntity).findOne({
      where: { id: fileId, ownerId: userId },
      withDeleted: true,
    })
    if (!file) {
      throw new HttpError(404, 'The file could not be found.')
    }
    if (file.deletedByFolderId) {
      throw new HttpError(409, 'Restore the containing folder before restoring this file.')
    }
    if (file.folderId && !(await dataSource.getRepository(Folder).findOneBy({
      id: file.folderId,
      ownerId: userId,
    }))) {
      throw new HttpError(409, 'Restore the containing folder before restoring this file.')
    }
    const backup = await dataSource.getRepository(Backup).findOneBy({
      id: backupId,
      fileId,
      status: BackupStatus.COMPLETED,
    })
    if (!backup) {
      throw new HttpError(404, 'The encrypted backup could not be found.')
    }
    const { encryptionVersion: backupEncryptionVersion, encryptionIv, encryptionAuthTag } = backup
    if (
      (backupEncryptionVersion === null && (encryptionIv !== null || encryptionAuthTag !== null)) ||
      (backupEncryptionVersion !== null &&
        (backupEncryptionVersion !== encryptionVersion || !encryptionIv || !encryptionAuthTag))
    ) {
      throw new HttpError(400, 'This backup does not have supported encryption metadata.')
    }

    const encryptedData = await readEncryptedBackup(backup.backupPath, environment)
    let restoredContent: Buffer
    try {
      restoredContent = recoverFileContent(encryptedData, {
        encryptionVersion: backupEncryptionVersion,
        encryptionIv,
        encryptionAuthTag,
        contentSha256: backup.contentSha256 ?? file.contentSha256,
        encryptedSha256: backup.encryptedSha256 ?? file.encryptedSha256,
      }, environment, file.classification)
    } catch (error) {
      await writeIntegrityAudit(
        dataSource,
        request,
        userId,
        file.id,
        environment,
        'FAILED',
        backupEncryptionVersion === null
          ? 'backup-content-integrity'
          : 'backup-authentication-and-integrity',
      )
      throw error
    }
    await scanAndRecordFileContent(dataSource, request, userId, file.id, restoredContent, environment)
    const preparedRestore = prepareFileContent(restoredContent, file.classification, environment)
    const restoredFile = await saveEncryptedFile(preparedRestore.storageData, environment)
    let replacedStoredName: string | undefined
    try {
      await dataSource.transaction(async (manager) => {
        await lockOwnerFolderTree(manager, userId)
        const files = manager.getRepository(FileEntity)
        const currentFile = await files.findOne({
          withDeleted: true,
          where: { id: file.id, ownerId: userId },
          lock: { mode: 'pessimistic_write' },
        })
        if (!currentFile) throw new HttpError(404, 'The file could not be found.')
        if (currentFile.deletedByFolderId) {
          throw new HttpError(409, 'Restore the containing folder before restoring this file.')
        }
        if (currentFile.folderId && !(await manager.getRepository(Folder).findOneBy({
          id: currentFile.folderId,
          ownerId: userId,
        }))) {
          throw new HttpError(409, 'Restore the containing folder before restoring this file.')
        }
        const currentSize = Number(currentFile.fileSize)
        if (!Number.isSafeInteger(currentSize) || currentSize < 0) {
          throw new HttpError(500, 'The stored file size is invalid. The backup restore was blocked.')
        }
        const additionalBytes = Math.max(0, restoredContent.length - currentSize)
        if (additionalBytes > 0) {
          await assertStorageCapacity(manager, userId, additionalBytes)
        }
        replacedStoredName = currentFile.storedName
        if (currentFile.deletedAt) {
          await files.recover(currentFile)
        }
        await files.update(
          { id: file.id, ownerId: userId },
          {
            storedName: restoredFile.storedName,
            filePath: restoredFile.filePath,
            fileSize: String(restoredContent.length),
            encryptionVersion: preparedRestore.encryptionVersion,
            encryptionIv: preparedRestore.encryptionIv,
            encryptionAuthTag: preparedRestore.encryptionAuthTag,
            contentSha256: preparedRestore.hashes.contentSha256,
            encryptedSha256: preparedRestore.hashes.encryptedSha256,
          },
        )
        await writeAuditLog(
          manager,
          request,
          AuditAction.FILE_INTEGRITY_CHECKED,
          userId,
          file.id,
          environment,
          {
            integrityResult: 'PASSED',
            verificationStep: preparedRestore.encryptionVersion === null
              ? 'backup-stored-content-sha256,content-sha256'
              : 'backup-stored-content-sha256,aes-256-gcm,content-sha256',
            legacyBaselineEstablished: !backup.encryptedSha256 || !backup.contentSha256,
          },
        )
        await writeAuditLog(manager, request, AuditAction.FILE_RESTORED, userId, file.id)
      })
    } catch (error) {
      await deleteEncryptedFile(restoredFile.storedName, environment).catch(() => {
        logger.error(
          { event: 'file.backup_restore_staging_cleanup_failed', fileId: file.id },
          'Staged encrypted backup data could not be removed after a failed restore',
        )
      })
      throw error
    }

    if (replacedStoredName) {
      await deleteEncryptedFile(replacedStoredName, environment).catch(() => {
        logger.error(
          { event: 'file.backup_restore_old_object_cleanup_failed', fileId: file.id },
          'Previous encrypted file data could not be removed after a successful backup restore',
        )
      })
    }

    response.status(200).json({ success: true, message: 'The file backup was restored successfully.' })
  }
}
