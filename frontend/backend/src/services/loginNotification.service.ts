import nodemailer from 'nodemailer'
import type { DataSource } from 'typeorm'
import type { EnvironmentConfig } from '../config/environment.js'
import { AuditAction, AuditLog } from '../entities/AuditLog.js'
import { logger } from '../utils/logger.js'

export async function notifyForNewLogin(
  dataSource: DataSource,
  environment: EnvironmentConfig,
  userId: string,
  email: string,
  ipAddress: string | null,
  userAgent: string | null,
): Promise<void> {
  try {
    const since = new Date(Date.now() - 90 * 24 * 60 * 60_000)
    const previousLogin = await dataSource.getRepository(AuditLog).createQueryBuilder('audit')
      .where('audit.userId = :userId', { userId })
      .andWhere('audit.action = :action', { action: AuditAction.LOGIN })
      .andWhere('audit.createdAt >= :since', { since })
      .getOne()
    if (!previousLogin) return

    const sameClient = await dataSource.getRepository(AuditLog).createQueryBuilder('audit')
      .where('audit.userId = :userId', { userId })
      .andWhere('audit.action = :action', { action: AuditAction.LOGIN })
      .andWhere('audit.createdAt >= :since', { since })
      .andWhere('audit.ipAddress IS NOT DISTINCT FROM :ipAddress', { ipAddress })
      .andWhere('audit.userAgent IS NOT DISTINCT FROM :userAgent', { userAgent })
      .getOne()
    if (sameClient) return
  } catch (error) {
    logger.error(
      { event: 'security.new_login_detection_failed', userId, errorType: error instanceof Error ? error.name : 'UnknownError' },
      'Could not check whether a sign-in came from a new device or network',
    )
    return
  }

  const { smtpHost, smtpPort, smtpUser, smtpPassword, smtpFrom } = environment
  if (!smtpHost || !smtpPort || !smtpUser || !smtpPassword || !smtpFrom) {
    logger.error({ event: 'security.new_login_email_not_configured', userId }, 'Could not deliver a new-login notification')
    return
  }
  const transport = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    requireTLS: smtpPort !== 465,
    auth: { user: smtpUser, pass: smtpPassword },
  })
  try {
    await transport.sendMail({
      from: smtpFrom,
      to: email,
      subject: 'New sign-in to your SecureVault account',
      text: [
        'A sign-in to your SecureVault account came from a device or network not seen in your recent login history.',
        `Time: ${new Date().toISOString()}`,
        `IP address: ${ipAddress ?? 'unavailable'}`,
        `Browser/device: ${userAgent ?? 'unavailable'}`,
        '',
        'If this was not you, sign in, report the login from Security Centre, and reset your password.',
      ].join('\n'),
    })
  } catch (error) {
    logger.error(
      { event: 'security.new_login_email_failed', userId, errorType: error instanceof Error ? error.name : 'UnknownError' },
      'Could not deliver a new-login notification',
    )
  } finally {
    transport.close()
  }
}
