import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import type { DataSource } from 'typeorm'
import type { EnvironmentConfig } from '../config/environment.js'
import {
  createAdminOverviewController,
  createAdminUsersController,
} from '../controllers/adminDashboardController.js'
import {
  createAdminSecurityAlertStatusController,
  createAdminSecurityAlertsController,
} from '../controllers/adminSecurityAlertController.js'
import {
  createChangeUserRoleController,
  createSetUserStorageQuotaController,
} from '../controllers/adminController.js'
import {
  createIdentityVerificationDecisionController,
  createIdentityVerificationQueueController,
} from '../controllers/identityVerificationController.js'
import { createAuthMiddleware } from '../middleware/authMiddleware.js'

const roleChangeRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many role changes. Please try again later.',
  },
})

const identityReviewRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many identity review decisions. Please try again later.',
  },
})

const storageQuotaRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many storage quota changes. Please try again later.',
  },
})

export function createAdminRoutes(dataSource: DataSource, environment: EnvironmentConfig): Router {
  const router = Router()
  router.get(
    '/overview',
    createAuthMiddleware(environment, dataSource),
    createAdminOverviewController(dataSource, environment),
  )
  router.get(
    '/users',
    createAuthMiddleware(environment, dataSource),
    createAdminUsersController(dataSource),
  )
  router.get(
    '/identity-verifications',
    createAuthMiddleware(environment, dataSource),
    createIdentityVerificationQueueController(dataSource, environment),
  )
  router.patch(
    '/identity-verifications/:userId',
    identityReviewRateLimit,
    createAuthMiddleware(environment, dataSource),
    createIdentityVerificationDecisionController(dataSource, environment),
  )
  router.get(
    '/alerts',
    createAuthMiddleware(environment, dataSource),
    createAdminSecurityAlertsController(dataSource),
  )
  router.patch(
    '/alerts/:alertId/status',
    createAuthMiddleware(environment, dataSource),
    createAdminSecurityAlertStatusController(dataSource, environment),
  )
  router.patch(
    '/users/:userId/role',
    roleChangeRateLimit,
    createAuthMiddleware(environment, dataSource),
    createChangeUserRoleController(dataSource, environment),
  )
  router.patch(
    '/users/:userId/storage-quota',
    storageQuotaRateLimit,
    createAuthMiddleware(environment, dataSource),
    createSetUserStorageQuotaController(dataSource, environment),
  )
  return router
}
