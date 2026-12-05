import { loadEnvironment } from '../src/config/environment.js'
import { createDatabaseDataSource } from '../src/config/database.js'
import { Backup } from '../src/entities/Backup.js'
import { FileEntity } from '../src/entities/File.js'
import { FileVersion } from '../src/entities/FileVersion.js'
import { prepareFileContent, recoverFileContent } from '../src/services/fileContent.service.js'
import {
  deleteEncryptedBackup,
  deleteEncryptedFile,
  readEncryptedBackup,
  readEncryptedFile,
  saveEncryptedBackup,
  saveEncryptedFile,
} from '../src/services/fileStorageService.js'
import { logger } from '../src/utils/logger.js'

async function main(): Promise<void> {
  if (!process.argv.includes('--confirm-standard-file-decryption')) {
    throw new Error(
      'This maintenance operation rewrites STANDARD files, versions, and backups as plaintext. Stop the application, create a verified backup, then rerun with --confirm-standard-file-decryption.',
    )
  }

  const environment = loadEnvironment()
  const dataSource = createDatabaseDataSource(environment)
  await dataSource.initialize()
  let migratedFiles = 0
  let migratedVersions = 0
  let migratedBackups = 0

  try {
    const files = await dataSource.getRepository(FileEntity).find({
      where: { classification: 'STANDARD' },
      withDeleted: true,
    })

    for (const file of files) {
      if (file.encryptionVersion === null && (file.encryptionIv !== null || file.encryptionAuthTag !== null)) {
        throw new Error('A standard file has inconsistent encryption metadata.')
      }
      if (file.encryptionVersion !== null) {
        const oldStoredName = file.storedName
        const oldEncryptionVersion = file.encryptionVersion
        const storedData = await readEncryptedFile(oldStoredName, environment)
        const content = recoverFileContent(storedData, file, environment, 'STANDARD')
        const prepared = prepareFileContent(content, 'STANDARD', environment)
        const replacement = await saveEncryptedFile(prepared.storageData, environment)
        try {
          await dataSource.transaction(async (manager) => {
            const result = await manager.getRepository(FileEntity).update(
              { id: file.id, encryptionVersion: oldEncryptionVersion },
              {
                storedName: replacement.storedName,
                filePath: replacement.filePath,
                encryptionVersion: null,
                encryptionIv: null,
                encryptionAuthTag: null,
                contentSha256: prepared.hashes.contentSha256,
                encryptedSha256: prepared.hashes.encryptedSha256,
              },
            )
            if (result.affected !== 1) {
              throw new Error('The standard file changed during the migration.')
            }
          })
        } catch (error) {
          await deleteEncryptedFile(replacement.storedName, environment)
          throw error
        }
        await deleteEncryptedFile(oldStoredName, environment)
        migratedFiles += 1
      }

      const versions = await dataSource.getRepository(FileVersion).findBy({ fileId: file.id })
      for (const version of versions) {
        if (
          version.encryptionVersion === null &&
          (version.encryptionIv !== null || version.encryptionAuthTag !== null)
        ) {
          throw new Error('A standard file version has inconsistent encryption metadata.')
        }
        if (version.encryptionVersion === null) continue
        const oldStoredName = version.storedName
        const oldEncryptionVersion = version.encryptionVersion
        const storedData = await readEncryptedFile(oldStoredName, environment)
        const content = recoverFileContent(storedData, version, environment, 'STANDARD')
        const prepared = prepareFileContent(content, 'STANDARD', environment)
        const replacement = await saveEncryptedFile(prepared.storageData, environment)
        try {
          await dataSource.transaction(async (manager) => {
            const result = await manager.getRepository(FileVersion).update(
              { id: version.id, encryptionVersion: oldEncryptionVersion },
              {
                storedName: replacement.storedName,
                encryptionVersion: null,
                encryptionIv: null,
                encryptionAuthTag: null,
                contentSha256: prepared.hashes.contentSha256,
                encryptedSha256: prepared.hashes.encryptedSha256,
              },
            )
            if (result.affected !== 1) {
              throw new Error('The standard file version changed during the migration.')
            }
          })
        } catch (error) {
          await deleteEncryptedFile(replacement.storedName, environment)
          throw error
        }
        await deleteEncryptedFile(oldStoredName, environment)
        migratedVersions += 1
      }

      const backups = await dataSource.getRepository(Backup).findBy({ fileId: file.id })
      for (const backup of backups) {
        if (
          backup.status === 'COMPLETED' &&
          backup.encryptionVersion === null &&
          (backup.encryptionIv !== null || backup.encryptionAuthTag !== null)
        ) {
          throw new Error('A standard file backup has inconsistent encryption metadata.')
        }
        if (backup.status !== 'COMPLETED' || backup.encryptionVersion === null) continue
        const oldBackupPath = backup.backupPath
        const oldEncryptionVersion = backup.encryptionVersion
        const storedData = await readEncryptedBackup(oldBackupPath, environment)
        const content = recoverFileContent(storedData, backup, environment, 'STANDARD')
        const prepared = prepareFileContent(content, 'STANDARD', environment)
        const replacementPath = await saveEncryptedBackup(prepared.storageData, environment)
        try {
          await dataSource.transaction(async (manager) => {
            const result = await manager.getRepository(Backup).update(
              { id: backup.id, encryptionVersion: oldEncryptionVersion },
              {
                backupPath: replacementPath,
                encryptionVersion: null,
                encryptionIv: null,
                encryptionAuthTag: null,
                contentSha256: prepared.hashes.contentSha256,
                encryptedSha256: prepared.hashes.encryptedSha256,
              },
            )
            if (result.affected !== 1) {
              throw new Error('The standard file backup changed during the migration.')
            }
          })
        } catch (error) {
          await deleteEncryptedBackup(replacementPath, environment)
          throw error
        }
        await deleteEncryptedBackup(oldBackupPath, environment)
        migratedBackups += 1
      }
    }

    logger.info(
      { event: 'files.standard_content_migrated', migratedFiles, migratedVersions, migratedBackups },
      'Standard file data, versions, and backups are now stored without encryption',
    )
  } finally {
    await dataSource.destroy()
  }
}

main().catch((error: unknown) => {
  logger.error(
    {
      event: 'files.standard_content_migration_failed',
      errorType: error instanceof Error ? error.name : 'UnknownError',
      message: error instanceof Error ? error.message : 'Unknown migration error',
    },
    'Standard file content migration failed',
  )
  process.exitCode = 1
})
