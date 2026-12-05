import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { EntityManager } from 'typeorm'
import { assertStorageCapacity } from '../src/services/storageQuota.service.js'
import { HttpError } from '../src/types/http.js'

function createManager(quotaBytes: string | null, usedBytes = '0') {
  const queries: string[] = []
  const manager = {
    async query(sql: string) {
      queries.push(sql)
      if (sql.includes('storage_quota_bytes')) return [{ quotaBytes }]
      if (sql.includes('SUM(version."file_size"')) return [{ usedBytes }]
      return []
    },
  } as unknown as EntityManager
  return { manager, queries }
}

test('storage quota allows unlimited accounts without issuing a usage scan', async () => {
  const { manager, queries } = createManager(null)
  await assertStorageCapacity(manager, 'user-id', 1_000_000)
  assert.equal(queries.length, 1)
  assert.match(queries[0], /FOR UPDATE/)
})

test('storage quota allows an operation that exactly reaches the configured limit', async () => {
  const { manager } = createManager('1000', '750')
  await assert.doesNotReject(assertStorageCapacity(manager, 'user-id', 250))
})

test('storage quota counts archived versions and rejects an over-limit operation', async () => {
  const { manager } = createManager('1000', '751')
  await assert.rejects(
    assertStorageCapacity(manager, 'user-id', 250),
    (error: unknown) => error instanceof HttpError && error.statusCode === 413,
  )
})

test('storage quota rejects a missing account and invalid byte counts', async () => {
  const missingAccount = {
    async query() { return [] },
  } as unknown as EntityManager
  await assert.rejects(
    assertStorageCapacity(missingAccount, 'missing-user', 1),
    (error: unknown) => error instanceof HttpError && error.statusCode === 401,
  )
  const { manager } = createManager(null)
  await assert.rejects(assertStorageCapacity(manager, 'user-id', Number.MAX_SAFE_INTEGER + 1), Error)
})
