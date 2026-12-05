import type { Request } from 'express'
import type { DataSource } from 'typeorm'
import type { EnvironmentConfig } from '../config/environment.js'
import { AuditAction } from '../entities/AuditLog.js'
import { writeAuditLog } from './auditLog.service.js'
import { scanUploadForMalware } from './malwareScanner.js'
import { HttpError } from '../types/http.js'

export async function scanAndRecordFileContent(
  dataSource: DataSource,
  request: Request,
  userId: string,
  fileId: string | null,
  contents: Buffer,
  environment: EnvironmentConfig,
): Promise<void> {
  try {
    await scanUploadForMalware(contents, environment)
  } catch (error) {
    if (error instanceof HttpError && error.statusCode === 422) {
      await dataSource.transaction((manager) =>
        writeAuditLog(
          manager,
          request,
          AuditAction.FILE_MALWARE_DETECTED,
          userId,
          fileId,
          environment,
          { sizeBytes: contents.length },
        ),
      )
    }
    throw error
  }
}
