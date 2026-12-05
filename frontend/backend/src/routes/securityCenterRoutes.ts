import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import type { DataSource } from 'typeorm'
import type { EnvironmentConfig } from '../config/environment.js'
import {
  createListLoginActivityController,
  createListSessionsController,
  createReportLoginActivityController,
  createRequestStepUpController,
  createRevokeOtherSessionsController,
  createRevokeSessionController,
  createVerifyStepUpController,
} from '../controllers/securityCenterController.js'
import { createAuthMiddleware } from '../middleware/authMiddleware.js'

const verificationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 6,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { success: false, message: 'Too many verification attempts. Please try again later.' },
})

export function createSecurityCenterRoutes(
  dataSource: DataSource,
  environment: EnvironmentConfig,
): Router {
  const router = Router()
  const authenticate = createAuthMiddleware(environment, dataSource)
  router.use(authenticate)
  router.post('/step-up/request', verificationLimiter, createRequestStepUpController(dataSource, environment))
  router.post('/step-up/verify', verificationLimiter, createVerifyStepUpController(dataSource, environment))
  router.get('/sessions', createListSessionsController(dataSource))
  router.delete('/sessions/:sessionId', createRevokeSessionController(dataSource, environment))
  router.post('/sessions/revoke-others', createRevokeOtherSessionsController(dataSource, environment))
  router.get('/login-activity', createListLoginActivityController(dataSource))
  router.post('/login-activity/:eventId/report', createReportLoginActivityController(dataSource, environment))
  return router
}
