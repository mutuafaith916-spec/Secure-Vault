import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import type { DataSource } from 'typeorm'
import type { EnvironmentConfig } from '../config/environment.js'
import { fileUploadRateLimit } from '../config/security.js'
import {
  createFileShareController,
  createListFileSharesController,
  createRevokeFileShareController,
} from '../controllers/fileShareController.js'
import {
  createFileUploadController,
  createListFilesController,
  createDownloadFileController,
  createDeleteFileController,
  createListDeletedFilesController,
  createListFileBackupsController,
  createRestoreFileBackupController,
} from '../controllers/fileController.js'
import { createAuthMiddleware } from '../middleware/authMiddleware.js'
import { createDataExportController } from '../controllers/dataExportController.js'
import { createFileOverviewController } from '../controllers/fileOverviewController.js'
import {
  createListFileVersionsController,
  createPreviewFileVersionController,
  createReplaceFileContentController,
  createRestoreFileVersionController,
} from '../controllers/fileVersionController.js'
import {
  createCopyFileController,
  createCreateFolderController,
  createDeleteFolderController,
  createListDeletedFoldersController,
  createListFoldersController,
  createMoveFileController,
  createRestoreFolderController,
  createUpdateFolderController,
} from '../controllers/folderController.js'

const uploadRateLimiter = rateLimit({
  windowMs: fileUploadRateLimit.windowMs,
  limit: fileUploadRateLimit.limit,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many uploads. Please try again later.',
  },
})

export function createFileRoutes(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): Router {
  const router = Router()
  router.get(
    '/export',
    createAuthMiddleware(environment, dataSource),
    createDataExportController(dataSource, environment),
  )
  router.get(
    '/overview',
    createAuthMiddleware(environment, dataSource),
    createFileOverviewController(dataSource),
  )
  router.get(
    '/',
    createAuthMiddleware(environment, dataSource),
    createListFilesController(dataSource),
  )
  router.get(
    '/trash',
    createAuthMiddleware(environment, dataSource),
    createListDeletedFilesController(dataSource),
  )
  router.get('/folders', createAuthMiddleware(environment, dataSource), createListFoldersController(dataSource))
  router.get('/folders/trash', createAuthMiddleware(environment, dataSource), createListDeletedFoldersController(dataSource))
  router.post('/folders', createAuthMiddleware(environment, dataSource), createCreateFolderController(dataSource, environment))
  router.patch('/folders/:id', createAuthMiddleware(environment, dataSource), createUpdateFolderController(dataSource, environment))
  router.delete('/folders/:id', createAuthMiddleware(environment, dataSource), createDeleteFolderController(dataSource, environment))
  router.post(
    '/folders/:id/restore',
    createAuthMiddleware(environment, dataSource),
    createRestoreFolderController(dataSource, environment),
  )
  router.post(
    '/',
    uploadRateLimiter,
    createAuthMiddleware(environment, dataSource),
    createFileUploadController(dataSource, environment),
  )
  router.get('/:id/versions', createAuthMiddleware(environment, dataSource), createListFileVersionsController(dataSource))
  router.put(
    '/:id/versions',
    uploadRateLimiter,
    createAuthMiddleware(environment, dataSource),
    createReplaceFileContentController(dataSource, environment),
  )
  router.get(
    '/:id/versions/:versionNumber/preview',
    createAuthMiddleware(environment, dataSource),
    createPreviewFileVersionController(dataSource, environment),
  )
  router.post(
    '/:id/versions/:versionNumber/restore',
    createAuthMiddleware(environment, dataSource),
    createRestoreFileVersionController(dataSource, environment),
  )
  router.post(
    '/:id/shares',
    createAuthMiddleware(environment, dataSource),
    createFileShareController(dataSource, environment),
  )
  router.post(
    '/:id/move',
    createAuthMiddleware(environment, dataSource),
    createMoveFileController(dataSource, environment),
  )
  router.post(
    '/:id/copy',
    uploadRateLimiter,
    createAuthMiddleware(environment, dataSource),
    createCopyFileController(dataSource, environment),
  )
  router.get(
    '/:id/shares',
    createAuthMiddleware(environment, dataSource),
    createListFileSharesController(dataSource),
  )
  router.get(
    '/:id/backups',
    createAuthMiddleware(environment, dataSource),
    createListFileBackupsController(dataSource),
  )
  router.post(
    '/:id/backups/:backupId/restore',
    createAuthMiddleware(environment, dataSource),
    createRestoreFileBackupController(dataSource, environment),
  )
  router.delete(
    '/:id/shares/:shareId',
    createAuthMiddleware(environment, dataSource),
    createRevokeFileShareController(dataSource, environment),
  )
  router.get(
    '/:id/download',
    createAuthMiddleware(environment, dataSource),
    createDownloadFileController(dataSource, environment),
  )
  router.delete('/:id', createAuthMiddleware(environment, dataSource), createDeleteFileController(dataSource, environment))
  return router
}
