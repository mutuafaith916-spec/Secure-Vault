import { Router } from 'express'
import type { DataSource } from 'typeorm'
import type { EnvironmentConfig } from '../config/environment.js'
import {
  createGetProfileController,
  createUpdateProfileController,
} from '../controllers/profileController.js'
import { createAuthMiddleware } from '../middleware/authMiddleware.js'

export function createProfileRoutes(dataSource: DataSource, environment: EnvironmentConfig): Router {
  const router = Router()
  router.get('/', createAuthMiddleware(environment, dataSource), createGetProfileController(dataSource, environment))
  router.patch('/', createAuthMiddleware(environment, dataSource), createUpdateProfileController(dataSource, environment))
  return router
}
