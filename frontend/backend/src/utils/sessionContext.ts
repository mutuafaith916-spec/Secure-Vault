import type { Request } from 'express'

export interface SessionContext {
  ipAddress: string | null
  userAgent: string | null
  deviceName: string | null
  browserName: string | null
}

export function getSessionContext(request: Pick<Request, 'ip' | 'get'>): SessionContext {
  const userAgent = request.get('user-agent')?.slice(0, 512) ?? null
  const browserName = userAgent?.match(/(Edg|Chrome|Firefox|Safari|OPR)\/[\d.]+/)?.[1] ?? null
  const deviceName = userAgent?.match(/(Windows|Mac OS X|Android|iPhone|iPad|Linux)/)?.[1] ?? null
  return {
    ipAddress: request.ip ?? null,
    userAgent,
    deviceName,
    browserName,
  }
}
