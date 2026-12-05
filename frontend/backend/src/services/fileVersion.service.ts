import type { EntityManager } from 'typeorm'
import type { EnvironmentConfig } from '../config/environment.js'
import { FileEntity } from '../entities/File.js'
import { FileVersion } from '../entities/FileVersion.js'
import { prepareFileContent, recoverFileContent } from './fileContent.service.js'
import { deleteEncryptedFile, saveEncryptedFile } from './fileStorageService.js'
import { HttpError } from '../types/http.js'

export async function decryptAndVerifyVersion(
  storedData: Buffer,
  metadata: Pick<FileEntity | FileVersion,
    'encryptionVersion' | 'encryptionIv' | 'encryptionAuthTag' | 'contentSha256' | 'encryptedSha256'>,
  environment: EnvironmentConfig,
  classification?: FileEntity['classification'],
): Promise<Buffer> {
  return recoverFileContent(storedData, metadata, environment, classification)
}

export async function archiveCurrentFileVersion(
  manager: EntityManager,
  file: FileEntity,
  storedData: Buffer,
  environment: EnvironmentConfig,
): Promise<FileVersion> {
  let content: Buffer
  try {
    content = recoverFileContent(storedData, file, environment, file.classification)
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'The current file could not be verified and was not changed.')
  }

  const prepared = prepareFileContent(content, file.classification, environment)
  const stored = await saveEncryptedFile(prepared.storageData, environment)
  const versions = manager.getRepository(FileVersion)
  try {
    const version = versions.create({
      fileId: file.id,
      versionNumber: file.currentVersion || 1,
      originalName: file.originalName,
      storedName: stored.storedName,
      fileSize: file.fileSize,
      mimeType: file.mimeType,
      encryptionVersion: prepared.encryptionVersion,
      encryptionIv: prepared.encryptionIv,
      encryptionAuthTag: prepared.encryptionAuthTag,
      contentSha256: prepared.hashes.contentSha256,
      encryptedSha256: prepared.hashes.encryptedSha256,
      createdBy: file.currentVersionUserId ?? file.ownerId,
      createdAt: file.updatedAt ?? file.createdAt,
    })
    return await versions.save(version)
  } catch (error) {
    await deleteEncryptedFile(stored.storedName, environment)
    throw error
  }
}
