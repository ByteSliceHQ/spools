import { test, expect } from 'bun:test'

import { target } from '../../src/cli/deployment'
const ref = 'a'.repeat(20)
const prod = 'b'.repeat(20)

const preview = {
  VERCEL_ENV: 'preview',
  SPOOLS_PRODUCTION_REF: prod,
  SPOOLS_PREVIEW_REF: ref,
  POSTGRES_URL:
    'postgres://postgres.' +
    ref +
    ':fake@aws-0-us-east-1.pooler.supabase.com:6543/postgres?sslmode=require',
}

test('preview verifies every URL, requires distinct trusted identities and selects a TLS session', () => {
  const url = target(preview, true)
  expect(url?.port).toBe('5432')
  expect(url?.searchParams.get('sslmode')).toBe('verify-full')

  expect(
    target(
      { ...preview, POSTGRES_URL: 'postgres://postgres@db.' + ref + '.supabase.co/postgres' },
      true,
    )?.hostname,
  ).toBe('db.' + ref + '.supabase.co')

  for (const patch of [
    { VERCEL_ENV: 'production' },
    { SPOOLS_PREVIEW_REF: '' },
    { SPOOLS_PRODUCTION_REF: ref },
    { DATABASE_URL: preview.POSTGRES_URL.replace(ref, prod) },
    { SPOOLS_MIGRATION_URL: preview.POSTGRES_URL.replace(ref, prod) },
    { POSTGRES_URL: preview.POSTGRES_URL + '&host=other' },
    { POSTGRES_URL: preview.POSTGRES_URL + '.wrong&user=bad' },
    { POSTGRES_URL_NON_POOLING: 'invalid' },
    { POSTGRES_URL: preview.POSTGRES_URL.replace('.com', '.com.evil') },
  ]) {
    expect(target({ ...preview, ...patch }, true)).toBeUndefined()
  }
})

test('production requires a matching credential-free target outside previews', () => {
  const env = {
    SPOOLS_DB_ENV: 'production',
    DATABASE_URL: 'postgres://app:fake@db.example.com/main',
    SPOOLS_DB_TARGET: 'app@db.example.com:5432/main',
  }

  expect(target(env, false)?.hostname).toBe('db.example.com')
  expect(target({ ...env, VERCEL_ENV: 'preview' }, false)).toBeUndefined()
  expect(target({ ...env, SPOOLS_DB_TARGET: '' }, false)).toBeUndefined()

  expect(
    target({ ...env, DATABASE_URL: env.DATABASE_URL + '?dbname=elsewhere' }, false),
  ).toBeUndefined()
})
