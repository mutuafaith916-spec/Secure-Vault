import type { EntityManager } from 'typeorm'
import { HttpError } from '../types/http.js'

interface QuotaRow {
  quotaBytes: string | null
}

interface UsageRow {
  usedBytes: string
}

export async function assertStorageCapacity(
  manager: EntityManager,
  userId: string,
  additionalBytes: number,
): Promise<void> {
  if (!Number.isSafeInteger(additionalBytes) || additionalBytes < 0) {
    throw new Error('Storage capacity checks require a non-negative safe integer.')
  }

  const accounts = await manager.query(
    `SELECT "storage_quota_bytes"::text AS "quotaBytes"
     FROM "users" WHERE "id" = $1 FOR UPDATE`,
    [userId],
  ) as QuotaRow[]
  if (accounts.length === 0) {
    throw new HttpError(401, 'Your session is invalid. Please sign in again.')
  }
  const quotaBytes = accounts[0].quotaBytes
  if (quotaBytes === null) return

  const usageRows = await manager.query(
    `SELECT (
       COALESCE((SELECT SUM("file_size"::numeric) FROM "files" WHERE "owner_id" = $1), 0)
       + COALESCE((
         SELECT SUM(version."file_size"::numeric)
         FROM "file_versions" version
         INNER JOIN "files" file ON file."id" = version."file_id"
         WHERE file."owner_id" = $1
       ), 0)
     )::text AS "usedBytes"`,
    [userId],
  ) as UsageRow[]
  const usedBytes = BigInt(usageRows[0]?.usedBytes ?? '0')
  if (usedBytes + BigInt(additionalBytes) > BigInt(quotaBytes)) {
    throw new HttpError(413, 'This file would exceed your storage quota.')
  }
}
