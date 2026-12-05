import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import type { Request, Response } from 'express'
import { test } from 'node:test'
import type { DataSource } from 'typeorm'
import type { EnvironmentConfig } from '../src/config/environment.js'
import { AuditAction, AuditLog } from '../src/entities/AuditLog.js'
import { Backup, BackupStatus } from '../src/entities/Backup.js'
import { FileEntity } from '../src/entities/File.js'
import { Folder } from '../src/entities/Folder.js'
import {
  createDownloadFileController,
  createFileUploadController,
  createRestoreFileBackupController,
} from '../src/controllers/fileController.js'
import { deleteEncryptedBackup, deleteEncryptedFile } from '../src/services/fileStorageService.js'
import { HttpError } from '../src/types/http.js'

const userId = randomUUID()
const parentFolderId = randomUUID()
const nestedFolderId = randomUUID()
const environment: EnvironmentConfig = {
  nodeEnv: 'test',
  port: 3000,
  corsOrigin: 'http://localhost:5173',
  databaseUrl: '',
  storageProvider: 'local',
  encryptionMasterKey: Buffer.alloc(32, 7).toString('base64'),
  securityAlertEmails: [],
  malwareScannerEnabled: false,
  malwareScannerCommand: 'clamscan',
}

function createHarness(quotaBytes: string | null = null, usedBytes = '0') {
  const files: FileEntity[] = []
  const backups: Backup[] = []
  const auditLogs: AuditLog[] = []
  const folderRecords: Folder[] = [
    { id: parentFolderId, ownerId: userId, parentId: null, name: 'Projects' } as Folder,
    { id: nestedFolderId, ownerId: userId, parentId: parentFolderId, name: '2026' } as Folder,
  ]
  const alertInsertParameters: unknown[][] = []
  let nextChainPosition = 1
  let currentQuotaBytes = quotaBytes
  let currentUsedBytes = usedBytes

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
      record.chainPosition = String(nextChainPosition++)
      auditLogs.push(record)
      return record
    },
  }
  const fileRepository = {
    create(value: Partial<FileEntity>) {
      return value as FileEntity
    },
    async save(file: FileEntity) {
      file.id ??= randomUUID()
      file.createdAt ??= new Date()
      file.updatedAt ??= file.createdAt
      file.deletedAt ??= null
      files.push(file)
      return file
    },
    async findOne(options: { where: Partial<FileEntity> }) {
      return files.find((candidate) =>
        candidate.id === options.where.id &&
        candidate.ownerId === options.where.ownerId,
      ) ?? null
    },
    createQueryBuilder() {
      const builder = {
        where() { return builder },
        andWhere() { return builder },
        setParameters() { return builder },
        async getOne() {
          return files[0] ?? null
        },
      }
      return builder
    },
    async update(criteria: Partial<FileEntity>, changes: Partial<FileEntity>) {
      const file = files.find((candidate) =>
        candidate.id === criteria.id &&
        (criteria.encryptedSha256 === undefined ||
          candidate.encryptedSha256 === criteria.encryptedSha256) &&
        (criteria.contentSha256 === undefined ||
          candidate.contentSha256 === criteria.contentSha256),
      )
      if (file) Object.assign(file, changes)
      return { affected: file ? 1 : 0 }
    },
  }
  const backupRepository = {
    create(value: Partial<Backup>) {
      return value as Backup
    },
    async save(backup: Backup) {
      backup.id ??= randomUUID()
      backup.createdAt ??= new Date()
      backups.push(backup)
      return backup
    },
    async findOneBy(criteria: Partial<Backup>) {
      return backups.find((backup) =>
        backup.id === criteria.id &&
        backup.fileId === criteria.fileId &&
        backup.status === criteria.status,
      ) ?? null
    },
  }
  const folderRepository = {
    async find(options: { where: { ownerId: string } }) {
      return folderRecords.filter((folder) => folder.ownerId === options.where.ownerId)
    },
  }
  const manager = {
    getRepository(entity: typeof AuditLog | typeof FileEntity | typeof Backup | typeof Folder) {
      if (entity === AuditLog) return auditRepository
      if (entity === FileEntity) return fileRepository
      if (entity === Folder) return folderRepository
      return backupRepository
    },
    async query(sql: string, parameters: unknown[] = []) {
      if (sql.includes('SELECT $1::inet::text')) return [{ ip_address: '127.0.0.1' }]
      if (sql.includes('storage_quota_bytes')) return [{ quotaBytes: currentQuotaBytes }]
      if (sql.includes('SUM(version."file_size"')) return [{ usedBytes: currentUsedBytes }]
      if (sql.includes('SELECT COUNT(*)')) return [{ count: 0 }]
      if (sql.includes('INSERT INTO "security_alerts"')) {
        alertInsertParameters.push(parameters)
      }
      return []
    },
  }
  const dataSource = {
    manager,
    async transaction<T>(callback: (transactionManager: typeof manager) => Promise<T>) {
      return callback(manager)
    },
    getRepository(entity: typeof AuditLog | typeof FileEntity | typeof Backup | typeof Folder) {
      return manager.getRepository(entity)
    },
  } as unknown as DataSource

  return {
    dataSource,
    files,
    backups,
    auditLogs,
    alertInsertParameters,
    setQuotaAndUsage(quota: string | null, used: string) {
      currentQuotaBytes = quota
      currentUsedBytes = used
    },
  }
}

function makeRequest(fileId?: string): Request {
  return {
    ip: '127.0.0.1',
    params: fileId ? { id: fileId } : {},
    query: {},
    user: { id: userId },
    get: () => 'SecureVault integrity test',
  } as unknown as Request
}

function makeResponse() {
  const output: { status?: number; body?: unknown; downloaded?: Buffer; headers: Record<string, string> } = {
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
      output.downloaded = body
      return response
    },
  } as unknown as Response
  return { response, output }
}

test('uploads exceeding a configured storage quota are rejected before metadata is committed', async () => {
  const harness = createHarness('5')
  const contents = Buffer.from('quota limit test')
  await assert.rejects(
    createFileUploadController(harness.dataSource, environment)(
      {
        ...makeRequest(),
        body: {
          originalName: 'quota-test.txt',
          mimeType: 'text/plain',
          contentBase64: contents.toString('base64'),
        },
      } as Request,
      makeResponse().response,
      () => undefined,
    ),
    (error: unknown) => error instanceof HttpError && error.statusCode === 413,
  )
  assert.equal(harness.files.length, 0)
  assert.equal(harness.backups.length, 0)
  assert.equal(harness.auditLogs.some((entry) => entry.action === AuditAction.FILE_UPLOADED), false)
})

test('backup restoration that would exceed quota is blocked without replacing the current encrypted object', async () => {
  const harness = createHarness()
  const content = Buffer.from('backup restore quota test')
  let storedName: string | undefined
  let backupPath: string | undefined
  try {
    await createFileUploadController(harness.dataSource, environment)(
      {
        ...makeRequest(),
        body: {
          originalName: 'restore-quota.txt',
          mimeType: 'text/plain',
          contentBase64: content.toString('base64'),
        },
      } as Request,
      makeResponse().response,
      () => undefined,
    )
    const file = harness.files[0]
    const backup = harness.backups[0]
    storedName = file.storedName
    backupPath = backup.backupPath
    file.fileSize = '1'
    harness.setQuotaAndUsage('2', '1')

    await assert.rejects(
      createRestoreFileBackupController(harness.dataSource, environment)(
        {
          ...makeRequest(file.id),
          params: { id: file.id, backupId: backup.id },
        } as Request,
        makeResponse().response,
        () => undefined,
      ),
      (error: unknown) => error instanceof HttpError && error.statusCode === 413,
    )

    assert.equal(file.storedName, storedName)
    assert.equal(file.fileSize, '1')
  } finally {
    if (storedName) await deleteEncryptedFile(storedName, environment)
    if (backupPath) await deleteEncryptedBackup(backupPath, environment)
  }
})

test('confidential classifications are encrypted in primary storage and backups', async () => {
  for (const classification of ['CONFIDENTIAL', 'HIGHLY_CONFIDENTIAL'] as const) {
    const harness = createHarness()
    const content = Buffer.from(`classified content: ${classification}`)
    let storedName: string | undefined
    let backupPath: string | undefined
    try {
      await createFileUploadController(harness.dataSource, environment)(
        {
          ...makeRequest(),
          body: {
            originalName: 'classified.txt',
            mimeType: 'text/plain',
            classification,
            contentBase64: content.toString('base64'),
          },
        } as Request,
        makeResponse().response,
        () => undefined,
      )

      const file = harness.files[0]
      const backup = harness.backups[0]
      storedName = file.storedName
      backupPath = backup.backupPath
      const storedData = await readFile(file.filePath)
      const backupData = await readFile(
        new URL(`../storage/encrypted-backups/${backupPath}`, import.meta.url),
      )
      assert.equal(file.encryptionVersion, 1)
      assert.ok(file.encryptionIv)
      assert.ok(file.encryptionAuthTag)
      assert.notDeepEqual(storedData, content)
      assert.deepEqual(backupData, storedData)
      assert.equal(backup.encryptionVersion, 1)
    } finally {
      if (storedName) await deleteEncryptedFile(storedName, environment)
      if (backupPath) await deleteEncryptedBackup(backupPath, environment)
    }
  }
})

test('standard uploads remain plaintext, download verifies them, and tampering is audited and blocked', async () => {
  const harness = createHarness()
  const fileContents = Buffer.alloc(5 * 1024 * 1024, 0x61)
  let storedName: string | undefined
  let backupPath: string | undefined
  try {
    const uploadController = createFileUploadController(harness.dataSource, environment)
    const uploadResponse = makeResponse()
    await uploadController(
      {
        ...makeRequest(),
        body: {
          originalName: 'large-test.txt',
          mimeType: 'text/plain',
          folderId: nestedFolderId,
          tags: ['Tax', 'tax', 'urgent'],
          contentBase64: fileContents.toString('base64'),
        },
      } as Request,
      uploadResponse.response,
      () => undefined,
    )

    assert.equal(uploadResponse.output.status, 201)
    assert.equal(harness.files.length, 1)
    assert.equal(harness.files[0].fileSize, String(fileContents.length))
    assert.equal(harness.files[0].folder, 'Projects/2026')
    assert.equal(harness.files[0].folderId, nestedFolderId)
    assert.deepEqual(harness.files[0].tags, ['Tax', 'urgent'])
    assert.equal(harness.files[0].encryptionVersion, null)
    assert.equal(harness.files[0].encryptionIv, null)
    assert.equal(harness.files[0].encryptionAuthTag, null)
    assert.match(harness.files[0].contentSha256, /^[a-f0-9]{64}$/)
    assert.match(harness.files[0].encryptedSha256, /^[a-f0-9]{64}$/)
    storedName = harness.files[0].storedName
    backupPath = harness.backups[0].backupPath
    const storedData = await readFile(harness.files[0].filePath)
    const storedBackupData = await readFile(
      new URL(`../storage/encrypted-backups/${backupPath}`, import.meta.url),
    )
    assert.deepEqual(storedData, fileContents)
    assert.deepEqual(storedBackupData, storedData)

    const downloadController = createDownloadFileController(harness.dataSource, environment)
    const downloadResponse = makeResponse()
    await downloadController(
      makeRequest(harness.files[0].id),
      downloadResponse.response,
      () => undefined,
    )

    assert.equal(downloadResponse.output.status, 200)
    assert.deepEqual(downloadResponse.output.downloaded, fileContents)
    assert.equal(downloadResponse.output.headers['Content-Type'], 'text/plain')
    assert.equal(downloadResponse.output.headers['Content-Disposition'], 'attachment; filename="large-test.txt"')
    assert.ok(harness.auditLogs.some((entry) =>
      entry.action === AuditAction.FILE_INTEGRITY_CHECKED &&
      entry.details.integrityResult === 'PASSED',
    ))

    await assert.rejects(
      downloadController(
        {
          ...makeRequest(harness.files[0].id),
          query: { format: 'decrypted' },
        } as Request,
        makeResponse().response,
        () => undefined,
      ),
      (error: unknown) => error instanceof HttpError && error.statusCode === 403,
    )

    await writeFile(harness.files[0].filePath, Buffer.from('tampered ciphertext'))
    await assert.rejects(
      downloadController(
        makeRequest(harness.files[0].id),
        makeResponse().response,
        () => undefined,
      ),
      (error: unknown) => error instanceof HttpError && error.statusCode === 400,
    )
    assert.ok(harness.auditLogs.some((entry) =>
      entry.action === AuditAction.FILE_INTEGRITY_CHECKED &&
      entry.details.integrityResult === 'FAILED' &&
      entry.details.verificationStep === 'stored-content-integrity',
    ))
    assert.equal(
      harness.alertInsertParameters.at(-1)?.[2],
      'files.integrity-verification-failed',
    )
  } finally {
    if (storedName) await deleteEncryptedFile(storedName, environment)
    if (backupPath) await deleteEncryptedBackup(backupPath, environment)
  }
})
