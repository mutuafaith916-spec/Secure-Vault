import { createHash, timingSafeEqual } from 'node:crypto'

export interface FileIntegrityHashes {
  contentSha256: string
  encryptedSha256: string
}

export function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

export function calculateFileIntegrityHashes(
  content: Buffer,
  encryptedContent: Buffer,
): FileIntegrityHashes {
  return {
    contentSha256: sha256(content),
    encryptedSha256: sha256(encryptedContent),
  }
}

export function matchesSha256(data: Buffer, expectedHash: string | null): boolean {
  if (!expectedHash || !/^[a-f0-9]{64}$/i.test(expectedHash)) {
    return false
  }

  const expected = Buffer.from(expectedHash, 'hex')
  const actual = Buffer.from(sha256(data), 'hex')
  return timingSafeEqual(actual, expected)
}
