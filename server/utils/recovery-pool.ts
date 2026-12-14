// Shared lazy Postgres pool for Password Recovery for Invited Players.
//
// WHY SHARED, UNLIKE world-invitation-atomic.ts's OWN PRIVATE POOL. Two
// different modules each need genuine row-locking transactions against the
// SAME underlying table (`eldra_accounts`) under the SAME least-privilege
// role (`eldra_recovery_writer`, scripts/directus/create-eldra-recovery-writer-role.mjs):
// server/utils/password-reset-atomic.ts (the reset fence/generation/
// token-consume transitions) and server/utils/local-sessions.ts (the one
// atomic, generation-gated session-issuance statement). Giving each its
// own private pool would mean two separate connection pools to the same
// database with the same credentials for no reason -- this module is the
// one place `ELDRA_RECOVERY_DB_URL` is read.
//
// Mirrors server/utils/character-resource-atomic.ts's own Pool/
// ConfigurationError/withPersistenceFailureHandling shape exactly.
import { Pool, type PoolConfig } from 'pg'

let pool: Pool | null = null

export class ConfigurationError extends Error {}

export function getRecoveryPool(): Pool {
  if (pool) return pool

  const connectionString = process.env.ELDRA_RECOVERY_DB_URL
  if (!connectionString) {
    throw new ConfigurationError('ELDRA_RECOVERY_DB_URL is not configured -- atomic recovery persistence cannot run')
  }

  const config: PoolConfig = {
    connectionString,
    // Small and bounded -- reset/login-issuance volume is low and bursty,
    // never a bulk path.
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000
  }

  pool = new Pool(config)
  return pool
}

export type PersistenceFailure = { ok: false; reason: 'persistence-unconfigured' | 'persistence-failure'; message: string }

export async function withPersistenceFailureHandling<T>(fn: () => Promise<T>): Promise<T | PersistenceFailure> {
  try {
    return await fn()
  } catch (error) {
    if (error instanceof ConfigurationError) {
      return { ok: false, reason: 'persistence-unconfigured', message: error.message }
    }
    return {
      ok: false,
      reason: 'persistence-failure',
      message: error instanceof Error ? error.message : 'Atomic recovery persistence failed for an unknown reason'
    }
  }
}

// Test-only: allows the integration suite to point this module at a
// disposable database and to close the pool between runs. Never imported
// by any production code path.
export function __setRecoveryPoolForTesting(testPool: Pool | null): void {
  pool = testPool
}

export async function __closeRecoveryPoolForTesting(): Promise<void> {
  if (pool) {
    await pool.end()
    pool = null
  }
}
