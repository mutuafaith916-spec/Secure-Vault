import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Request, Response } from 'express'
import { test } from 'node:test'
import type { DataSource } from 'typeorm'
import type { EnvironmentConfig } from '../src/config/environment.js'
import { AuditLog, AuditAction } from '../src/entities/AuditLog.js'
import { FileEntity } from '../src/entities/File.js'
import { FileVersion } from '../src/entities/FileVersion.js'
import {
  createPreviewFileVersionController,
  createReplaceFileContentController,
  createRestoreFileVersionController,
} from '../src/controllers/fileVersionController.js'
import { calculateFileIntegrityHashes } from '../src/services/fileIntegrity.js'
import { encryptFile } from '../src/services/fileEncryptionService.js'
import {
  deleteEncryptedFile,
  readEncryptedFile,
  saveEncryptedFile,
} from '../src/services/fileStorageService.js'
import { HttpError } from '../src/types/http.js'

const userId = randomUUID()
const environment: EnvironmentConfig = {
  nodeEnv: 'test',
  port: 3000,
  corsOrigin: 'http://localhost:5173',
  databaseUrl: '',
  storageProvider: 'local',
  encryptionMasterKey: Buffer.alloc(32, 19).toString('base64'),
  securityAlertEmails: [],
  malwareScannerEnabled: false,
  malwareScannerCommand: 'clamscan',
}

function createHarness(initialFile: FileEntity) {
  const versions: FileVersion[] = []
  const auditLogs: AuditLog[] = []
  let chainPosition = 1
  const fileRepository = {
    async findOneBy(criteria: Partial<FileEntity>) {
      return initialFile.id === criteria.id && initialFile.ownerId === criteria.ownerId
        ? initialFile
        : null
    },
    async findOne(options: { where: Partial<FileEntity> }) {
      return initialFile.id === options.where.id && initialFile.ownerId === options.where.ownerId
        ? initialFile
        : null
    },
    async save(file: FileEntity) {
      Object.assign(initialFile, file, { updatedAt: new Date() })
      return initialFile
    },
  }
  const versionRepository = {
    create(value: Partial<FileVersion>) {
      return value as FileVersion
    },
    async save(version: FileVersion) {
      version.id ??= randomUUID()
      version.createdAt ??= new Date()
      versions.push(version)
      return version
    },
    async findOneBy(criteria: Partial<FileVersion>) {
      return versions.find((version) =>
        version.fileId === criteria.fileId && version.versionNumber === criteria.versionNumber,
      ) ?? null
    },
  }
  const auditRepository = {
    async find() {
      const last = auditLogs.at(-1)
      return last
        ? [{ entryHash: last.entryHash, chainPosition: last.chainPosition }]
        : []
    },
    create(value: Partial<AuditLog>) {
      return value as AuditLog
    },
    async save(record: AuditLog) {
      record.chainPosition = String(chainPosition++)
      auditLogs.push(record)
      return record
    },
  }
  const manager = {
    getRepository(entity: typeof FileEntity | typeof FileVersion | typeof AuditLog) {
      if (entity === FileEntity) return fileRepository
      if (entity === FileVersion) return versionRepository
      return auditRepository
    },
    async query(sql: string) {
      if (sql.includes('SELECT $1::inet::text')) return [{ ip_address: '127.0.0.1' }]
      if (sql.includes('storage_quota_bytes')) return [{ quotaBytes: null }]
      return []
    },
  }
  const dataSource = {
    getRepository: manager.getRepository,
    async transaction<T>(callback: (transactionManager: typeof manager) => Promise<T>) {
      return callback(manager)
    },
  } as unknown as DataSource
  return { dataSource, versions, auditLogs }
}

function makeRequest(
  fileId: string,
  params: Record<string, string> = {},
  body: Record<string, unknown> = {},
): Request {
  return {
    ip: '127.0.0.1',
    params: { id: fileId, ...params },
    body,
    user: { id: userId },
    get: () => 'file version test',
  } as unknown as Request
}

function makeResponse() {
  const output: { status?: number; body?: unknown; sent?: Buffer; headers: Record<string, string> } = {
    headers: {},
  }
  const response = {
    status(code: number) {
      output.status = code
      return response
    },
    json(body: unknown) {
      output.body = body
      return response
    },
    setHeader(name: string, value: string) {
      output.headers[name] = value
      return response
    },
    send(body: Buffer) {
      output.sent = body
      return response
    },
  } as unknown as Response
  return { response, output }
}

test('standard file history is stored without encryption and restores as a new verified version', async () => {
  const originalContent = Buffer.from('original version contents')
  const replacementContent = Buffer.from('replacement version contents')
  const originalEncrypted = encryptFile(originalContent, environment)
  const originalStored = await saveEncryptedFile(originalEncrypted.encryptedData, environment)
  const originalHashes = calculateFileIntegrityHashes(originalContent, originalEncrypted.encryptedData)
  const file = {
    id: randomUUID(),
    ownerId: userId,
    originalName: 'original.txt',
    storedName: originalStored.storedName,
    filePath: originalStored.filePath,
    fileSize: String(originalContent.length),
    mimeType: 'text/plain',
    classification: 'STANDARD',
    encryptionVersion: 1,
    encryptionIv: originalEncrypted.iv,
    encryptionAuthTag: originalEncrypted.authTag,
    contentSha256: originalHashes.contentSha256,
    encryptedSha256: originalHashes.encryptedSha256,
    currentVersion: 1,
    currentVersionUserId: userId,
    createdAt: new Date('2025-01-01T00:00:00Z'),
    updatedAt: new Date('2025-01-01T00:00:00Z'),
  } as FileEntity
  const harness = createHarness(file)

  try {
    const replaceResponse = makeResponse()
    await createReplaceFileContentController(harness.dataSource, environment)(
      makeRequest(file.id, {}, {
        expectedCurrentVersion: 1,
        originalName: 'replacement.txt',
        mimeType: 'text/plain',
        contentBase64: replacementContent.toString('base64'),
      }),
      replaceResponse.response,
      () => undefined,
    )

    assert.equal(replaceResponse.output.status, 200)
    assert.equal(file.currentVersion, 2)
    assert.equal(file.originalName, 'replacement.txt')
    assert.equal(harness.versions.length, 1)
    assert.equal(harness.versions[0].versionNumber, 1)
    assert.equal(harness.versions[0].originalName, 'original.txt')
    assert.equal(harness.versions[0].encryptionVersion, null)
    assert.deepEqual(await readEncryptedFile(harness.versions[0].storedName, environment), originalContent)
    assert.equal(file.encryptionVersion, null)
    assert.deepEqual(await readEncryptedFile(file.storedName, environment), replacementContent)

    const previewResponse = makeResponse()
    await createPreviewFileVersionController(harness.dataSource, environment)(
      makeRequest(file.id, { versionNumber: '1' }),
      previewResponse.response,
      () => undefined,
    )
    assert.equal(previewResponse.output.status, 200)
    assert.deepEqual(previewResponse.output.sent, originalContent)
    assert.equal(previewResponse.output.headers['Cache-Control'], 'no-store')

    const restoreResponse = makeResponse()
    await createRestoreFileVersionController(harness.dataSource, environment)(
      makeRequest(file.id, { versionNumber: '1' }, { expectedCurrentVersion: 2 }),
      restoreResponse.response,
      () => undefined,
    )
    assert.equal(restoreResponse.output.status, 200)
    assert.equal(file.currentVersion, 3)
    assert.equal(file.originalName, 'original.txt')
    assert.equal(file.encryptionVersion, null)
    assert.deepEqual(await readEncryptedFile(file.storedName, environment), originalContent)
    assert.equal(harness.versions.length, 2)
    assert.equal(harness.versions[1].versionNumber, 2)
    assert.ok(harness.auditLogs.some((entry) =>
      entry.action === AuditAction.FILE_INTEGRITY_CHECKED &&
      entry.details.verificationStep === 'file-version-restore' &&
      entry.details.integrityResult === 'PASSED',
    ))
  } finally {
    await Promise.all([
      deleteEncryptedFile(originalStored.storedName, environment),
      ...harness.versions.map((version) => deleteEncryptedFile(version.storedName, environment)),
      ...(file.storedName !== originalStored.storedName
        ? [deleteEncryptedFile(file.storedName, environment)]
        : []),
    ])
  }
})

test('stale replacement is rejected without changing the current version', async () => {
  const content = Buffer.from('current content')
  const encrypted = encryptFile(content, environment)
  const stored = await saveEncryptedFile(encrypted.encryptedData, environment)
  const hashes = calculateFileIntegrityHashes(content, encrypted.encryptedData)
  const file = {
    id: randomUUID(),
    ownerId: userId,
    originalName: 'current.txt',
    storedName: stored.storedName,
    filePath: stored.filePath,
    fileSize: String(content.length),
    mimeType: 'text/plain',
    classification: 'STANDARD',
    encryptionVersion: 1,
    encryptionIv: encrypted.iv,
    encryptionAuthTag: encrypted.authTag,
    contentSha256: hashes.contentSha256,
    encryptedSha256: hashes.encryptedSha256,
    currentVersion: 2,
    currentVersionUserId: userId,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as FileEntity
  const harness = createHarness(file)

  try {
    await assert.rejects(
      createReplaceFileContentController(harness.dataSource, environment)(
        makeRequest(file.id, {}, {
          expectedCurrentVersion: 1,
          originalName: 'stale.txt',
          mimeType: 'text/plain',
          contentBase64: Buffer.from('stale replacement').toString('base64'),
        }),
        makeResponse().response,
        () => undefined,
      ),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409,
    )
    assert.equal(file.currentVersion, 2)
    assert.equal(file.originalName, 'current.txt')
    assert.equal(harness.versions.length, 0)
    assert.deepEqual(await readEncryptedFile(file.storedName, environment), encrypted.encryptedData)
  } finally {
    await deleteEncryptedFile(stored.storedName, environment)
  }
})
