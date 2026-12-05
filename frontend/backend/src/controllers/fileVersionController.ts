import type { Request, RequestHandler } from 'express'
import type { DataSource } from 'typeorm'
import { FileEntity } from '../entities/File.js'
import { FileVersion } from '../entities/FileVersion.js'
import { User } from '../entities/User.js'
import { AuditAction } from '../entities/AuditLog.js'
import type { EnvironmentConfig } from '../config/environment.js'
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js'
import { archiveCurrentFileVersion, decryptAndVerifyVersion } from '../services/fileVersion.service.js'
import { prepareFileContent } from '../services/fileContent.service.js'
import { readEncryptedFile, saveEncryptedFile, deleteEncryptedFile } from '../services/fileStorageService.js'
import { scanAndRecordFileContent } from '../services/fileScanning.service.js'
import { validateUploadFile } from '../services/uploadValidation.js'
import { maximumUploadBytes } from '../config/security.js'
import { consumeStepUpAuthorization } from '../services/stepUpAuth.service.js'
import { assertStorageCapacity } from '../services/storageQuota.service.js'
import { writeAuditLog } from '../services/auditLog.service.js'
import { HttpError } from '../types/http.js'
import { logger } from '../utils/logger.js'
import { lockOwnerFolderTree } from '../services/folderManagement.service.js'

const maximumUploadBase64Characters = Math.ceil(maximumUploadBytes / 3) * 4
const canonicalBase64 = /^[A-Za-z0-9+/]*={0,2}$/
const previewMimeTypes = new Set([
  'application/pdf',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/csv',
  'text/plain',
])

function getUserId(request: Request): string {
  const userId = (request as AuthenticatedRequest).user?.id
  if (!userId) throw new HttpError(401, 'Please log in to continue.')
  return userId
}

function parseExpectedVersion(value: unknown): number {
  if (!Number.isSafeInteger(value) || typeof value !== 'number' || value < 1) {
    throw new HttpError(400, 'The expected current file version is required.')
  }
  return value
}

function parseVersionNumber(value: string | string[] | undefined): number {
  if (typeof value !== 'string' || !/^[1-9]\d{0,8}$/.test(value)) {
    throw new HttpError(400, 'A valid file version number is required.')
  }
  const versionNumber = Number(value)
  if (!Number.isSafeInteger(versionNumber)) throw new HttpError(400, 'A valid file version number is required.')
  return versionNumber
}

function parseFileId(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || !value) throw new HttpError(400, 'A valid file identifier is required.')
  return value
}

async function findOwnedFile(dataSource: DataSource, fileId: string, userId: string) {
  if (!fileId) throw new HttpError(400, 'A valid file identifier is required.')
  const file = await dataSource.getRepository(FileEntity).findOneBy({ id: fileId, ownerId: userId })
  if (!file) throw new HttpError(404, 'The file could not be found.')
  return file
}

async function findActor(dataSource: DataSource, userId: string) {
  return dataSource.getRepository(User).findOne({
    where: { id: userId },
    select: { id: true, fullName: true, email: true },
  })
}

export function createListFileVersionsController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const userId = getUserId(request)
    const file = await findOwnedFile(dataSource, parseFileId(request.params.id), userId)
    const [archived, currentActor] = await Promise.all([
      dataSource.getRepository(FileVersion).find({
        where: { fileId: file.id },
        order: { versionNumber: 'DESC' },
        select: {
          id: true,
          versionNumber: true,
          fileSize: true,
          mimeType: true,
          createdBy: true,
          createdAt: true,
        },
      }),
      findActor(dataSource, file.currentVersionUserId ?? file.ownerId),
    ])
    const creatorIds = [...new Set(archived.map((version) => version.createdBy).filter(
      (id): id is string => Boolean(id),
    ))]
    const users = creatorIds.length
      ? await dataSource.getRepository(User).find({
        where: creatorIds.map((id) => ({ id })),
        select: { id: true, fullName: true, email: true },
      })
      : []
    const actorsById = new Map(users.map((actor) => [actor.id, actor]))
    response.status(200).json({
      success: true,
      currentVersion: file.currentVersion,
      versions: [
        {
          id: null,
          versionNumber: file.currentVersion,
          fileSize: file.fileSize,
          mimeType: file.mimeType,
          createdAt: file.updatedAt,
          createdBy: currentActor
            ? { id: currentActor.id, fullName: currentActor.fullName, email: currentActor.email }
            : null,
          current: true,
        },
        ...archived.map((version) => {
          const creator = version.createdBy ? actorsById.get(version.createdBy) : undefined
          return {
            id: version.id,
            versionNumber: version.versionNumber,
            fileSize: version.fileSize,
            mimeType: version.mimeType,
            createdAt: version.createdAt,
            createdBy: creator
              ? { id: creator.id, fullName: creator.fullName, email: creator.email }
              : null,
            current: false,
          }
        }),
      ].sort((first, second) => second.versionNumber - first.versionNumber),
    })
  }
}

export function createReplaceFileContentController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const userId = getUserId(request)
    const fileId = parseFileId(request.params.id)
    const body = request.body as Record<string, unknown> | null
    if (!body || typeof body !== 'object') {
      throw new HttpError(400, 'Provide the replacement file content and expected current version.')
    }
    const expectedCurrentVersion = parseExpectedVersion(body.expectedCurrentVersion)
    const mimeType = body.mimeType
    const contentBase64 = body.contentBase64
    if (typeof mimeType !== 'string' || typeof contentBase64 !== 'string') {
      throw new HttpError(400, 'Provide a MIME type and base64-encoded replacement content.')
    }
    if (
      !contentBase64 ||
      contentBase64.length > maximumUploadBase64Characters ||
      contentBase64.length % 4 !== 0 ||
      !canonicalBase64.test(contentBase64)
    ) {
      throw new HttpError(400, 'The replacement content must be valid base64 data and no larger than 5 MB.')
    }
    const content = Buffer.from(contentBase64, 'base64')
    if (content.toString('base64') !== contentBase64 || !content.length || content.length > maximumUploadBytes) {
      throw new HttpError(400, 'The replacement content must be valid base64 data and no larger than 5 MB.')
    }

    const initialFile = await findOwnedFile(dataSource, fileId ?? '', userId)
    const originalName = typeof body.originalName === 'string' ? body.originalName : initialFile.originalName
    validateUploadFile(originalName, mimeType.trim(), content)
    await scanAndRecordFileContent(dataSource, request, userId, initialFile.id, content, environment)
    const prepared = prepareFileContent(content, initialFile.classification, environment)
    const stored = await saveEncryptedFile(prepared.storageData, environment)

    let archivedStoredName: string | undefined
    let oldStoredName: string | undefined
    let nextVersion = expectedCurrentVersion + 1
    try {
      const updatedFile = await dataSource.transaction(async (manager) => {
        await lockOwnerFolderTree(manager, userId)
        await assertStorageCapacity(manager, userId, content.length)
        const files = manager.getRepository(FileEntity)
        const file = await files.findOne({
          where: { id: initialFile.id, ownerId: userId },
          lock: { mode: 'pessimistic_write' },
        })
        if (!file) throw new HttpError(404, 'The file could not be found.')
        if (file.currentVersion !== expectedCurrentVersion) {
          throw new HttpError(409, 'This file changed since it was opened. Refresh the file list before updating it.')
        }
        oldStoredName = file.storedName
        const previousEncrypted = await readEncryptedFile(file.storedName, environment)
        const archived = await archiveCurrentFileVersion(manager, file, previousEncrypted, environment)
        archivedStoredName = archived.storedName
        nextVersion = file.currentVersion + 1
        Object.assign(file, {
          originalName,
          storedName: stored.storedName,
          filePath: stored.filePath,
          fileSize: String(content.length),
          mimeType: mimeType.trim(),
          encryptionVersion: prepared.encryptionVersion,
          encryptionIv: prepared.encryptionIv,
          encryptionAuthTag: prepared.encryptionAuthTag,
          contentSha256: prepared.hashes.contentSha256,
          encryptedSha256: prepared.hashes.encryptedSha256,
          currentVersion: nextVersion,
          currentVersionUserId: userId,
        })
        const saved = await files.save(file)
        await writeAuditLog(
          manager,
          request,
          AuditAction.FILE_VERSION_CREATED,
          userId,
          file.id,
          environment,
          { versionNumber: nextVersion, archivedVersionNumber: archived.versionNumber },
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
            verificationStep: initialFile.classification === 'STANDARD'
              ? 'file-version-upload-content-hash'
              : 'file-version-upload-encryption-round-trip',
            versionNumber: nextVersion,
          },
        )
        return saved
      })
      if (oldStoredName && oldStoredName !== stored.storedName) {
        await deleteEncryptedFile(oldStoredName, environment).catch((error: unknown) => {
          logger.error(
            { event: 'file.version_old_object_cleanup_failed', fileId: updatedFile.id, errorType: error instanceof Error ? error.name : 'UnknownError' },
            'Old encrypted current-version object could not be removed after version creation',
          )
        })
      }
      response.status(200).json({
        success: true,
        message: initialFile.classification === 'STANDARD'
          ? 'A new standard file version was uploaded without encryption.'
          : 'A new encrypted file version was uploaded.',
        file: {
          id: updatedFile.id,
          originalName: updatedFile.originalName,
          fileSize: updatedFile.fileSize,
          mimeType: updatedFile.mimeType,
          currentVersion: updatedFile.currentVersion,
          createdAt: updatedFile.updatedAt,
        },
      })
    } catch (error) {
      const cleanupNames = [stored.storedName, archivedStoredName].filter(
        (name): name is string => Boolean(name),
      )
      const cleanup = await Promise.allSettled(cleanupNames.map((name) => deleteEncryptedFile(name, environment)))
      if (cleanup.some((result) => result.status === 'rejected')) {
        logger.error(
          { event: 'file.version_upload_cleanup_failed', fileId, cleanupFailureCount: cleanup.filter((result) => result.status === 'rejected').length },
          'Version upload failed and encrypted temporary data could not all be removed',
        )
      }
      throw error
    }
  }
}

export function createPreviewFileVersionController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const userId = getUserId(request)
    const file = await findOwnedFile(dataSource, parseFileId(request.params.id), userId)
    const versionNumber = parseVersionNumber(request.params.versionNumber)
    const version = await dataSource.getRepository(FileVersion).findOneBy({
      fileId: file.id,
      versionNumber,
    })
    if (!version) throw new HttpError(404, 'The requested previous version could not be found.')
    if (!previewMimeTypes.has(version.mimeType.toLowerCase())) {
      throw new HttpError(415, 'Preview is not available for this file type. Download the file instead.')
    }
    if (file.classification === 'CONFIDENTIAL' || file.classification === 'HIGHLY_CONFIDENTIAL') {
      const action = file.classification === 'HIGHLY_CONFIDENTIAL'
        ? 'PREVIEW_HIGHLY_CONFIDENTIAL'
        : 'PREVIEW_CONFIDENTIAL'
      await dataSource.transaction((manager) => consumeStepUpAuthorization(
        manager,
        environment,
        userId,
        request.get('x-reauthentication-token'),
        action,
        `${file.id}:${version.versionNumber}`,
      ))
    }

    const encryptedData = await readEncryptedFile(version.storedName, environment)
    let content: Buffer
    try {
      content = await decryptAndVerifyVersion(encryptedData, version, environment, file.classification)
    } catch (error) {
      await dataSource.transaction((manager) =>
        writeAuditLog(manager, request, AuditAction.FILE_INTEGRITY_CHECKED, userId, file.id, environment, {
          integrityResult: 'FAILED',
          verificationStep: 'file-version-preview-verification',
          versionNumber,
        }),
      )
      throw error
    }
    await dataSource.transaction((manager) =>
      writeAuditLog(manager, request, AuditAction.FILE_VIEWED, userId, file.id, environment, {
        preview: true,
        versionNumber,
        integrityResult: 'PASSED',
      }),
    )
    response.status(200)
    response.setHeader('Content-Type', version.mimeType)
    response.setHeader('Content-Disposition', 'inline')
    response.setHeader('Content-Length', String(content.length))
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
    response.send(content)
  }
}

export function createRestoreFileVersionController(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): RequestHandler {
  return async (request, response) => {
    const userId = getUserId(request)
    const initialFile = await findOwnedFile(dataSource, parseFileId(request.params.id), userId)
    const versionNumber = parseVersionNumber(request.params.versionNumber)
    const body = request.body as Record<string, unknown> | null
    const expectedCurrentVersion = parseExpectedVersion(body?.expectedCurrentVersion)
    if (expectedCurrentVersion === versionNumber) {
      throw new HttpError(400, 'The current version is already active.')
    }
    const version = await dataSource.getRepository(FileVersion).findOneBy({
      fileId: initialFile.id,
      versionNumber,
    })
    if (!version) throw new HttpError(404, 'The requested previous version could not be found.')
    if (initialFile.classification === 'CONFIDENTIAL' || initialFile.classification === 'HIGHLY_CONFIDENTIAL') {
      await dataSource.transaction((manager) => consumeStepUpAuthorization(
        manager,
        environment,
        userId,
        request.get('x-reauthentication-token'),
        'RESTORE_FILE_VERSION',
        `${initialFile.id}:${versionNumber}`,
      ))
    }

    const archivedEncrypted = await readEncryptedFile(version.storedName, environment)
    const restoredContent = await decryptAndVerifyVersion(
      archivedEncrypted,
      version,
      environment,
      initialFile.classification,
    )
    await scanAndRecordFileContent(dataSource, request, userId, initialFile.id, restoredContent, environment)
    const prepared = prepareFileContent(restoredContent, initialFile.classification, environment)
    const stored = await saveEncryptedFile(prepared.storageData, environment)
    let archivedStoredName: string | undefined
    let oldStoredName: string | undefined

    try {
      const restored = await dataSource.transaction(async (manager) => {
        await lockOwnerFolderTree(manager, userId)
        await assertStorageCapacity(manager, userId, Number(version.fileSize))
        const files = manager.getRepository(FileEntity)
        const file = await files.findOne({
          where: { id: initialFile.id, ownerId: userId },
          lock: { mode: 'pessimistic_write' },
        })
        if (!file) throw new HttpError(404, 'The file could not be found.')
        if (file.currentVersion !== expectedCurrentVersion) {
          throw new HttpError(409, 'This file changed since version history was opened. Refresh before restoring.')
        }
        oldStoredName = file.storedName
        const currentEncrypted = await readEncryptedFile(file.storedName, environment)
        const archivedCurrent = await archiveCurrentFileVersion(manager, file, currentEncrypted, environment)
        archivedStoredName = archivedCurrent.storedName
        const nextVersion = file.currentVersion + 1
        Object.assign(file, {
          originalName: version.originalName,
          storedName: stored.storedName,
          filePath: stored.filePath,
          fileSize: version.fileSize,
          mimeType: version.mimeType,
          encryptionVersion: prepared.encryptionVersion,
          encryptionIv: prepared.encryptionIv,
          encryptionAuthTag: prepared.encryptionAuthTag,
          contentSha256: prepared.hashes.contentSha256,
          encryptedSha256: prepared.hashes.encryptedSha256,
          currentVersion: nextVersion,
          currentVersionUserId: userId,
        })
        const saved = await files.save(file)
        await writeAuditLog(manager, request, AuditAction.FILE_RESTORED, userId, file.id, environment, {
          restoredVersionNumber: versionNumber,
          newVersionNumber: nextVersion,
          previousCurrentVersion: expectedCurrentVersion,
          integrityResult: 'PASSED',
        })
        await writeAuditLog(manager, request, AuditAction.FILE_INTEGRITY_CHECKED, userId, file.id, environment, {
          integrityResult: 'PASSED',
          verificationStep: 'file-version-restore',
          restoredVersionNumber: versionNumber,
          newVersionNumber: nextVersion,
        })
        return saved
      })
      if (oldStoredName && oldStoredName !== stored.storedName) {
        await deleteEncryptedFile(oldStoredName, environment).catch((error: unknown) => {
          logger.error(
            { event: 'file.version_restore_cleanup_failed', fileId: restored.id, errorType: error instanceof Error ? error.name : 'UnknownError' },
            'Previous encrypted current-version object could not be removed after restore',
          )
        })
      }
      response.status(200).json({
        success: true,
        message: `Version ${versionNumber} was validated and restored as version ${restored.currentVersion}.`,
        currentVersion: restored.currentVersion,
      })
    } catch (error) {
      const cleanupNames = [stored.storedName, archivedStoredName].filter(
        (name): name is string => Boolean(name),
      )
      const cleanup = await Promise.allSettled(cleanupNames.map((name) => deleteEncryptedFile(name, environment)))
      if (cleanup.some((result) => result.status === 'rejected')) {
        logger.error(
          { event: 'file.version_restore_cleanup_failed', fileId: initialFile.id, cleanupFailureCount: cleanup.filter((result) => result.status === 'rejected').length },
          'Version restore failed and encrypted temporary data could not all be removed',
        )
      }
      throw error
    }
  }
}
