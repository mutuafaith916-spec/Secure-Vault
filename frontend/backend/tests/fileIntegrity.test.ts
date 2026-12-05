import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import type { EnvironmentConfig } from '../src/config/environment.js'
import { decryptFile, encryptFile } from '../src/services/fileEncryptionService.js'
import { calculateFileIntegrityHashes, matchesSha256 } from '../src/services/fileIntegrity.js'

const environment: EnvironmentConfig = {
  nodeEnv: 'test',
  port: 3000,
  corsOrigin: 'http://localhost:5173',
  databaseUrl: '',
  encryptionMasterKey: randomBytes(32).toString('base64'),
  securityAlertEmails: [],
}

test('SHA-256 digests verify encrypted bytes and the decrypted original content', () => {
  const content = Buffer.from('SecureVault integrity test content')
  const encrypted = encryptFile(content, environment)
  const decrypted = decryptFile(
    encrypted.encryptedData,
    encrypted.iv,
    encrypted.authTag,
    environment,
  )
  const hashes = calculateFileIntegrityHashes(content, encrypted.encryptedData)

  assert.equal(matchesSha256(encrypted.encryptedData, hashes.encryptedSha256), true)
  assert.equal(matchesSha256(decrypted, hashes.contentSha256), true)
  assert.notEqual(hashes.contentSha256, hashes.encryptedSha256)
})

test('SHA-256 integrity verification rejects tampered ciphertext, content, and malformed digests', () => {
  const content = Buffer.from('content protected by SecureVault')
  const encrypted = encryptFile(content, environment)
  const hashes = calculateFileIntegrityHashes(content, encrypted.encryptedData)
  const changedCiphertext = Buffer.from(encrypted.encryptedData)
  changedCiphertext[0] ^= 1

  assert.equal(matchesSha256(changedCiphertext, hashes.encryptedSha256), false)
  assert.equal(matchesSha256(Buffer.from('different content'), hashes.contentSha256), false)
  assert.equal(matchesSha256(content, 'invalid-digest'), false)
  assert.equal(matchesSha256(content, null), false)
})
