import type { RequestHandler } from 'express'
import type { DataSource } from 'typeorm'
import { Backup, BackupStatus } from '../entities/Backup.js'
import { FileEntity } from '../entities/File.js'
import { FileShare } from '../entities/FileShare.js'
import { User } from '../entities/User.js'
import type { AuthenticatedRequest } from '../middleware/authMiddleware.js'
import { HttpError } from '../types/http.js'

export function createFileOverviewController(dataSource: DataSource): RequestHandler {
  return async (request, response) => {
    const userId = (request as AuthenticatedRequest).user?.id
    if (!userId) {
      throw new HttpError(401, 'Please sign in to view your account overview.')
    }

    const now = new Date()
    const files = dataSource.getRepository(FileEntity)
    const shares = dataSource.getRepository(FileShare)
    const backups = dataSource.getRepository(Backup)
    const [ownedFiles, storageBreakdownRows, sharesGiven, sharesReceived, backupGroups, user] =
      await Promise.all([
        files.countBy({ ownerId: userId }),
        dataSource.query(
          `WITH storage_items AS (
             SELECT file."file_size"::numeric AS bytes, file."mime_type" AS mime_type,
               file."classification" AS classification,
               COALESCE(NULLIF(file."folder", ''), 'Root') AS folder
             FROM "files" file
             WHERE file."owner_id" = $1
             UNION ALL
             SELECT version."file_size"::numeric, file."mime_type", file."classification",
               COALESCE(NULLIF(file."folder", ''), 'Root')
             FROM "file_versions" version
             INNER JOIN "files" file ON file."id" = version."file_id"
             WHERE file."owner_id" = $1
           ),
           dimensions AS (
             SELECT 'fileType' AS dimension, mime_type AS label, bytes FROM storage_items
             UNION ALL
             SELECT 'folder', folder, bytes FROM storage_items
             UNION ALL
             SELECT 'classification', classification, bytes FROM storage_items
           )
           SELECT dimension, label, SUM(bytes)::text AS bytes
           FROM dimensions
           GROUP BY dimension, label
           ORDER BY dimension, SUM(bytes) DESC`,
          [userId],
        ) as Promise<Array<{ dimension: string; label: string; bytes: string }>>,
        shares.createQueryBuilder('share')
          .innerJoin('share.file', 'file')
          .where('share.sharedBy = :userId', { userId })
          .andWhere('file.ownerId = :userId', { userId })
          .andWhere('file.deletedAt IS NULL')
          .andWhere('(share.expiresAt IS NULL OR share.expiresAt > :now)', { now })
          .getCount(),
        shares.createQueryBuilder('share')
          .innerJoin('share.file', 'file')
          .where('share.sharedWith = :userId', { userId })
          .andWhere('file.deletedAt IS NULL')
          .andWhere('(share.expiresAt IS NULL OR share.expiresAt > :now)', { now })
          .getCount(),
        backups.createQueryBuilder('backup')
          .innerJoin('backup.file', 'file')
          .select('backup.status', 'status')
          .addSelect('COUNT(backup.id)', 'count')
          .where('file.ownerId = :userId', { userId })
          .andWhere('file.deletedAt IS NULL')
          .groupBy('backup.status')
          .getRawMany<{ status: BackupStatus; count: string }>(),
        dataSource.getRepository(User).findOne({
          where: { id: userId },
          select: {
            id: true,
            fullName: true,
            email: true,
            role: true,
            storageQuotaBytes: true,
            mfaEnabled: true,
            profession: true,
            professionOther: true,
            organization: true,
            identityVerificationStatus: true,
            identityReviewedAt: true,
          },
        }),
      ])

    if (!user) {
      throw new HttpError(401, 'Your session is invalid. Please sign in again.')
    }
    const typeUsage = storageBreakdownRows.filter((row) => row.dimension === 'fileType')
    const storageUsedBytes = typeUsage.reduce((total, row) => total + BigInt(row.bytes), 0n)
    const quotaBytes = user.storageQuotaBytes === null ? null : BigInt(user.storageQuotaBytes)
    const remainingBytes = quotaBytes === null
      ? null
      : quotaBytes > storageUsedBytes ? quotaBytes - storageUsedBytes : 0n
    const usagePercentage = quotaBytes === null
      ? null
      : quotaBytes === 0n
        ? (storageUsedBytes === 0n ? 0 : 100)
        : Math.min(100, Number((storageUsedBytes * 10_000n) / quotaBytes) / 100)
    const backupCounts = {
      completed: 0,
      pending: 0,
      failed: 0,
    }
    for (const group of backupGroups) {
      if (group.status === BackupStatus.COMPLETED) backupCounts.completed = Number(group.count)
      if (group.status === BackupStatus.PENDING) backupCounts.pending = Number(group.count)
      if (group.status === BackupStatus.FAILED) backupCounts.failed = Number(group.count)
    }

    response.status(200).json({
      success: true,
      overview: {
        filesOwned: ownedFiles,
        storageUsedBytes: storageUsedBytes.toString(),
        storageQuotaBytes: quotaBytes?.toString() ?? null,
        storageRemainingBytes: remainingBytes?.toString() ?? null,
        storageUsagePercentage: usagePercentage,
        storageByFileType: typeUsage.map(({ label, bytes }) => ({ label, bytes })),
        storageByFolder: storageBreakdownRows
          .filter((row) => row.dimension === 'folder')
          .map(({ label, bytes }) => ({ label, bytes })),
        storageByClassification: storageBreakdownRows
          .filter((row) => row.dimension === 'classification')
          .map(({ label, bytes }) => ({ label, bytes })),
        sharesGiven,
        sharesReceived,
        backups: backupCounts,
        account: {
          fullName: user.fullName,
          email: user.email,
          role: user.role,
          mfaEnabled: user.mfaEnabled,
          profession: user.profession,
          professionOther: user.professionOther,
          organization: user.organization,
          identityVerificationStatus: user.identityVerificationStatus,
          identityReviewedAt: user.identityReviewedAt,
        },
      },
    })
  }
}
