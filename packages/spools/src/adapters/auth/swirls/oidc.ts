import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  type KeyObject,
  randomBytes,
  verify as verifySignature,
} from 'node:crypto'

import { Predicate } from 'effect'
import { z } from 'zod'

import { parseJson } from '../../../server/runtime/json'

/**
 * Pure OIDC, JWKS, PKCE and encrypted-cookie primitives for the Swirls Fabric
 * auth adapter. No network calls happen here: JWKS fetching is passed in as a
 * callback so tests and offline verification stay deterministic.
 */

export type Jwk = {
  readonly kty?: string
  readonly kid?: string
  readonly alg?: string
  readonly use?: string
  readonly n?: string
  readonly e?: string
  readonly crv?: string
  readonly x?: string
  readonly y?: string
}

export type PkcePair = {
  readonly verifier: string
  readonly challenge: string
}

export type JwtHeader = {
  readonly alg: string
  readonly kid?: string
  readonly typ?: string
}

export type JwtClaims = {
  readonly sub: string
  readonly iss: string
  readonly aud?: string | readonly string[]
  readonly azp?: string
  readonly exp: number
  readonly nbf?: number
  readonly iat?: number
  readonly nonce?: string
  readonly email?: string
  readonly email_verified?: boolean
  readonly name?: string
  readonly given_name?: string
  readonly family_name?: string
}

const jwtHeaderSchema = z
  .object({
    alg: z.string().min(1),
    kid: z.string().min(1).optional(),
    typ: z.string().optional(),
  })
  .loose()

const jwtClaimsSchema = z
  .object({
    sub: z.string().min(1),
    iss: z.string().min(1),
    aud: z.union([z.string(), z.array(z.string())]).optional(),
    azp: z.string().optional(),
    exp: z.number().finite(),
    nbf: z.number().finite().optional(),
    iat: z.number().finite().optional(),
    nonce: z.string().optional(),
    email: z.string().optional(),
    email_verified: z.boolean().optional(),
    name: z.string().optional(),
    given_name: z.string().optional(),
    family_name: z.string().optional(),
  })
  .loose()

/** Reads the `kid` from an unverified JWT header, or null if malformed. */
export function kidOf(token: string): string | null {
  const parts = token.split('.')

  if (parts.length !== 3 || !parts[0]) {
    return null
  }

  const parsed = jwtHeaderSchema.safeParse(
    parseJson(Buffer.from(parts[0], 'base64url').toString('utf8')),
  )

  return parsed.success ? (parsed.data.kid ?? null) : null
}

export type JwksKeyring = {
  readonly keyFor: (kid: string | null) => Promise<KeyObject | null>
  readonly clear: () => void
}

/**
 * Caches OIDC signing keys by `kid` with bounded refresh: concurrent requests
 * share one fetch, and unknown `kid`s never trigger more than one refresh per
 * `refreshMs`, preventing forged tokens from hammering the JWKS endpoint.
 */
export function jwksKeyring(
  fetchJwks: () => Promise<readonly Jwk[]>,
  options: {
    readonly refreshMs?: number
    readonly maxAgeMs?: number
    readonly now?: () => number
  } = {},
): JwksKeyring {
  const refreshMs = options.refreshMs ?? 60_000
  const maxAgeMs = options.maxAgeMs ?? 3_600_000
  const now = options.now ?? Date.now
  let keys = new Map<string, KeyObject>()
  let fallbackKey: KeyObject | null = null
  let fetchedAt = Number.NEGATIVE_INFINITY
  let inflight: Promise<void> | null = null

  const refresh = (): Promise<void> => {
    inflight ??= fetchJwks()
      .then((list) => {
        const next = new Map<string, KeyObject>()
        let first: KeyObject | null = null

        for (const jwk of list) {
          if (jwk.use && jwk.use !== 'sig') {
            continue
          }

          try {
            const key = createPublicKey({ key: { ...jwk }, format: 'jwk' })
            first ??= key

            if (jwk.kid) {
              next.set(jwk.kid, key)
            }
          } catch {
            // Ignore unsupported or malformed JWKs in the set.
          }
        }

        keys = next
        fallbackKey = next.size <= 1 ? first : null
      })
      .catch(() => undefined)
      .finally(() => {
        fetchedAt = now()
        inflight = null
      })

    return inflight
  }

  return {
    async keyFor(kid) {
      const stale = now() - fetchedAt >= maxAgeMs
      const hit = kid ? (keys.get(kid) ?? null) : fallbackKey

      if (hit && !stale) {
        return hit
      }

      if (now() - fetchedAt < refreshMs && !inflight) {
        return hit
      }

      await refresh()
      return kid ? (keys.get(kid) ?? null) : fallbackKey
    },
    clear() {
      keys = new Map()
      fallbackKey = null
      fetchedAt = Number.NEGATIVE_INFINITY
    },
  }
}

const HASH_BY_ALG = {
  RS256: 'sha256',
  RS384: 'sha384',
  RS512: 'sha512',
  ES256: 'sha256',
  ES384: 'sha384',
  ES512: 'sha512',
  EdDSA: null,
} as const

type SupportedAlg = keyof typeof HASH_BY_ALG

const isSupportedAlg = (alg: string): alg is SupportedAlg => Object.hasOwn(HASH_BY_ALG, alg)

const EC_ALGS = new Set(['ES256', 'ES384', 'ES512'])

export type VerifyJwtOptions = {
  readonly issuer: string
  readonly audience?: string
  readonly authorizedParties?: readonly string[]
  readonly nonce?: string
  readonly clockSkewSeconds?: number
  readonly nowSeconds?: number
}

const matchesAudience = (
  aud: string | readonly string[] | undefined,
  expected: string,
): boolean => {
  if (!aud) {
    return false
  }

  return Predicate.isString(aud) ? aud === expected : aud.includes(expected)
}

/**
 * Verifies a JWT's cryptographic signature offline against `keyring` and checks
 * `iss`, `exp`, `nbf`, `aud`, `nonce`, and `authorizedParties`. Returns the
 * validated claims or `null` if anything is invalid.
 */
export async function verifyJwt(
  token: string,
  keyring: JwksKeyring,
  options: VerifyJwtOptions,
): Promise<JwtClaims | null> {
  const parts = token.split('.')

  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return null
  }

  const [rawHeader, rawPayload, rawSig] = parts

  const headerParsed = jwtHeaderSchema.safeParse(
    parseJson(Buffer.from(rawHeader, 'base64url').toString('utf8')),
  )

  if (!headerParsed.success) {
    return null
  }

  const { alg, kid } = headerParsed.data

  if (!isSupportedAlg(alg)) {
    return null
  }

  const key = await keyring.keyFor(kid ?? null)

  if (!key) {
    return null
  }

  const signingInput = Buffer.from(`${rawHeader}.${rawPayload}`, 'utf8')
  const signature = Buffer.from(rawSig, 'base64url')
  const digest = HASH_BY_ALG[alg]

  let valid = false

  try {
    valid = EC_ALGS.has(alg)
      ? verifySignature(
          digest ?? undefined,
          signingInput,
          { key, dsaEncoding: 'ieee-p1363' },
          signature,
        )
      : verifySignature(digest ?? undefined, signingInput, key, signature)
  } catch {
    return null
  }

  if (!valid) {
    return null
  }

  const claimsParsed = jwtClaimsSchema.safeParse(
    parseJson(Buffer.from(rawPayload, 'base64url').toString('utf8')),
  )

  if (!claimsParsed.success) {
    return null
  }

  const claims = claimsParsed.data
  const skew = options.clockSkewSeconds ?? 30
  const nowSec = options.nowSeconds ?? Math.floor(Date.now() / 1000)
  const expectedIssuer = options.issuer.replace(/\/+$/, '')

  if (claims.iss.replace(/\/+$/, '') !== expectedIssuer) {
    return null
  }

  if (claims.exp + skew <= nowSec) {
    return null
  }

  if (claims.nbf !== undefined && claims.nbf - skew > nowSec) {
    return null
  }

  if (options.audience && !matchesAudience(claims.aud, options.audience)) {
    return null
  }

  if (options.nonce !== undefined && claims.nonce !== options.nonce) {
    return null
  }

  if (options.authorizedParties && options.authorizedParties.length > 0) {
    const allowed = options.authorizedParties
    const azpMatches = claims.azp !== undefined && allowed.includes(claims.azp)
    const audMatches = allowed.some((party) => matchesAudience(claims.aud, party))

    if (!azpMatches && !audMatches) {
      return null
    }
  }

  return claims
}

// ── PKCE ─────────────────────────────────────────────────────────────────────

export function createPkce(): PkcePair {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

// ── Encrypted session & transaction cookies (AES-256-GCM) ───────────────────

const deriveKey = (secret: string, purpose: string): Buffer =>
  createHash('sha256').update(`spools-swirls-auth:${purpose}:${secret}`).digest()

export function sealCookie(payload: string, secret: string, purpose: string): string {
  const key = deriveKey(secret, purpose)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(`spools-swirls.${purpose}`, 'utf8'))
  const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1.${iv.toString('base64url')}.${encrypted.toString('base64url')}.${tag.toString('base64url')}`
}

export function openCookie(sealed: string, secret: string, purpose: string): string | null {
  const parts = sealed.split('.')

  if (parts.length !== 4 || parts[0] !== 'v1' || !parts[1] || !parts[2] || !parts[3]) {
    return null
  }

  try {
    const key = deriveKey(secret, purpose)
    const iv = Buffer.from(parts[1], 'base64url')
    const encrypted = Buffer.from(parts[2], 'base64url')
    const tag = Buffer.from(parts[3], 'base64url')

    if (iv.byteLength !== 12 || tag.byteLength !== 16) {
      return null
    }

    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAAD(Buffer.from(`spools-swirls.${purpose}`, 'utf8'))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

export function readCookie(headers: Headers, name: string): string | null {
  const raw = headers.get('cookie')

  if (!raw) {
    return null
  }

  for (const part of raw.split(';')) {
    const idx = part.indexOf('=')

    if (idx < 0) {
      continue
    }

    const key = part.slice(0, idx).trim()

    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim())
    }
  }

  return null
}

export function serializeCookie(
  name: string,
  value: string,
  options: { readonly maxAge: number; readonly secure: boolean },
): string {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${options.maxAge}`,
  ]

  if (options.secure) {
    attrs.push('Secure')
  }

  return attrs.join('; ')
}

/** Ensures post-login redirects stay on this site (no open redirects). */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return '/'
  }

  return value
}
