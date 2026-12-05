import type { EnvironmentConfig } from '../config/environment.js'
import type { FileEntity } from '../entities/File.js'
import { decryptFile, encryptFile } from './fileEncryptionService.js'
import { calculateFileIntegrityHashes, matchesSha256 } from './fileIntegrity.js'
import type { FileIntegrityHashes } from './fileIntegrity.js'
import { HttpError } from '../types/http.js'

export type FileClassification = FileEntity['classification']

export interface StoredFileContentMetadata {
  encryptionVersion: number | null
  encryptionIv: string | null
  encryptionAuthTag: string | null
  contentSha256: string | null
  encryptedSha256: string | null
}

export interface PreparedFileContent {
  storageData: Buffer
  encryptionVersion: number | null
  encryptionIv: string | null
  encryptionAuthTag: string | null
  hashes: FileIntegrityHashes
}

export function prepareFileContent(
  content: Buffer,
  classification: FileClassification,
  environment: EnvironmentConfig,
): PreparedFileContent {
  if (!Buffer.isBuffer(content)) {
    throw new HttpError(400, 'Invalid file data.')
  }

  if (classification === 'STANDARD') {
    return {
      storageData: content,
      encryptionVersion: null,
      encryptionIv: null,
      encryptionAuthTag: null,
      hashes: calculateFileIntegrityHashes(content, content),
    }
  }

  const encrypted = encryptFile(content, environment)
  const roundTripContent = decryptFile(
    encrypted.encryptedData,
    encrypted.iv,
    encrypted.authTag,
    environment,
  )
  const hashes = calculateFileIntegrityHashes(content, encrypted.encryptedData)
  if (
    !roundTripContent.equals(content) ||
    !matchesSha256(roundTripContent, hashes.contentSha256) ||
    !matchesSha256(encrypted.encryptedData, hashes.encryptedSha256)
  ) {
    throw new HttpError(500, 'File encryption integrity verification failed.')
  }

  return {
    storageData: encrypted.encryptedData,
    encryptionVersion: 1,
    encryptionIv: encrypted.iv,
    encryptionAuthTag: encrypted.authTag,
    hashes,
  }
}

export function recoverFileContent(
  storedData: Buffer,
  metadata: StoredFileContentMetadata,
  environment: EnvironmentConfig,
  classification?: FileClassification,
): Buffer {
  if (!Buffer.isBuffer(storedData)) {
    throw new HttpError(400, 'Invalid stored file data.')
  }
  if (metadata.encryptedSha256 && !matchesSha256(storedData, metadata.encryptedSha256)) {
    throw new HttpError(400, 'Stored file integrity verification failed. The operation was blocked.')
  }

  let content: Buffer
  if (metadata.encryptionVersion === null) {
    if (classification && classification !== 'STANDARD') {
      throw new HttpError(400, 'Confidential files must have encryption metadata.')
    }
    if (metadata.encryptionIv !== null || metadata.encryptionAuthTag !== null) {
      throw new HttpError(400, 'Invalid file encryption metadata.')
    }
    content = storedData
  } else {
    if (metadata.encryptionVersion !== 1 || !metadata.encryptionIv || !metadata.encryptionAuthTag) {
      throw new HttpError(400, 'This file uses unsupported encryption metadata.')
    }
    content = decryptFile(
      storedData,
      metadata.encryptionIv,
      metadata.encryptionAuthTag,
      environment,
    )
  }

  if (metadata.contentSha256 && !matchesSha256(content, metadata.contentSha256)) {
    throw new HttpError(400, 'File content integrity verification failed. The operation was blocked.')
  }
  return content
}
