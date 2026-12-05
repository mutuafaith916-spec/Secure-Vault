import assert from 'node:assert/strict'
import type { Request, Response } from 'express'
import { test } from 'node:test'
import type { DataSource } from 'typeorm'
import { createCreateFolderController } from '../src/controllers/folderController.js'
import { Folder } from '../src/entities/Folder.js'
import { buildFolderPaths, validateFolderName } from '../src/services/folderManagement.service.js'
import { HttpError } from '../src/types/http.js'

const ownerId = '9b0a7f62-44e1-4eb1-9c0d-e8cd7557bff1'
const otherOwnerId = '7b4e98fd-0b41-4e31-bf1f-eed9e13e55b3'
const otherOwnerFolderId = 'e51bacb9-c36b-43f0-a190-65836a877e68'

test('folder paths are built from nested parent relationships', () => {
  const paths = buildFolderPaths([
    { id: 'child', name: 'Reports', parentId: 'parent' },
    { id: 'parent', name: 'Projects', parentId: null },
  ])
  assert.equal(paths.get('parent'), 'Projects')
  assert.equal(paths.get('child'), 'Projects/Reports')
})

test('folder path construction rejects cycles and paths over 512 characters', () => {
  assert.throws(
    () => buildFolderPaths([
      { id: 'first', name: 'One', parentId: 'second' },
      { id: 'second', name: 'Two', parentId: 'first' },
    ]),
    (error: unknown) => error instanceof HttpError && error.statusCode === 409,
  )
  assert.throws(
    () => buildFolderPaths([
      { id: 'parent', name: 'a'.repeat(260), parentId: null },
      { id: 'child', name: 'b'.repeat(260), parentId: 'parent' },
    ]),
    (error: unknown) => error instanceof HttpError && error.statusCode === 400,
  )
})

test('folder names reject path separators and control characters', () => {
  assert.equal(validateFolderName(' Research '), 'Research')
  assert.throws(() => validateFolderName('../private'), HttpError)
  assert.throws(() => validateFolderName('bad\u0000name'), HttpError)
})

test('creating a folder rejects a parent folder owned by another user', async () => {
  const repository = {
    async find(options: { where: { ownerId: string } }) {
      assert.equal(options.where.ownerId, ownerId)
      return [{
        id: otherOwnerFolderId,
        ownerId: otherOwnerId,
        name: 'Private folder',
        parentId: null,
      }].filter((folder) => folder.ownerId === options.where.ownerId)
    },
  }
  const manager = {
    getRepository(entity: typeof Folder) {
      assert.equal(entity, Folder)
      return repository
    },
    async query() {
      return []
    },
  }
  const dataSource = {
    manager,
    async transaction<T>(callback: (transactionManager: typeof manager) => Promise<T>) {
      return callback(manager)
    },
  } as unknown as DataSource
  const request = {
    body: { name: 'Private child', parentId: otherOwnerFolderId },
    user: { id: ownerId },
  } as unknown as Request
  const response = {
    status() { return response },
    json() { return response },
  } as unknown as Response

  await assert.rejects(
    createCreateFolderController(dataSource, {
      nodeEnv: 'test',
      port: 3000,
      corsOrigin: 'http://localhost:5173',
      databaseUrl: '',
      storageProvider: 'local',
      encryptionMasterKey: Buffer.alloc(32, 1).toString('base64'),
      securityAlertEmails: [],
      malwareScannerEnabled: false,
      malwareScannerCommand: 'clamscan',
    })(
      request,
      response,
      () => undefined,
    ),
    (error: unknown) => error instanceof HttpError && error.statusCode === 404,
  )
})
