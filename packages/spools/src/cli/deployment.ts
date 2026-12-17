type Env = Readonly<Record<string, string | undefined>>

/** Supabase identifies the project in the direct hostname or session pool username. */
function project(url: URL) {
  const direct = /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(url.hostname)?.[1]

  if (direct && url.username === 'postgres') {
    return direct
  }

  if (/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname)) {
    return /^postgres\.([a-z0-9]{20})$/.exec(url.username)?.[1]
  }

  return undefined
}

function connection(value: string | undefined) {
  if (!value || !URL.canParse(value)) {
    return undefined
  }

  const url = new URL(value)

  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname ||
    !/^[a-zA-Z0-9_.-]+$/.test(url.username) ||
    !/^\/[a-zA-Z0-9_-]+$/.test(url.pathname) ||
    url.hash
  ) {
    return undefined
  }

  // Rebuild options. A query argument must never override the verified host, user or database.
  if (
    [...url.searchParams.keys()].some(
      (key) => !['sslmode', 'pgbouncer', 'connection_limit', 'connect_timeout'].includes(key),
    )
  ) {
    return undefined
  }

  url.search = ''

  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    url.searchParams.set('sslmode', 'verify-full')
  }

  return url
}

export function target(env: Env, preview: boolean) {
  const vercel = env['VERCEL_ENV']

  if (vercel && vercel !== (preview ? 'preview' : 'production')) {
    return undefined
  }

  if (env['VERCEL'] && !vercel) {
    return undefined
  }

  if (env['SPOOLS_DB_ENV'] && env['SPOOLS_DB_ENV'] !== (preview ? 'preview' : 'production')) {
    return undefined
  }

  if (preview) {
    if (!vercel && env['SPOOLS_DB_ENV'] !== 'preview') {
      return undefined
    }

    const expected = env['SPOOLS_PREVIEW_REF']
    const production = env['SPOOLS_PRODUCTION_REF']

    if (!expected || !production || !/^[a-z0-9]{20}$/.test(production) || expected === production) {
      return undefined
    }

    const candidates = [
      env['SPOOLS_MIGRATION_URL'],
      env['DATABASE_URL'],
      env['POSTGRES_URL'],
      env['POSTGRES_URL_NON_POOLING'],
    ]
      .filter((item): item is string => !!item)
      .map(connection)

    if (
      !candidates.length ||
      candidates.some(
        (url) =>
          !url ||
          project(url) !== expected ||
          url.pathname !== '/postgres' ||
          !['', '5432', '6543'].includes(url.port),
      )
    ) {
      return undefined
    }

    const session =
      candidates.find((url) => url?.hostname.endsWith('.pooler.supabase.com')) ?? candidates[0]

    if (!session) {
      return undefined
    }

    session.port = '5432'
    return session
  }

  if (env['SPOOLS_DB_ENV'] !== 'production') {
    return undefined
  }

  const url = connection(env['SPOOLS_MIGRATION_URL'] ?? env['DATABASE_URL'])

  if (
    !url ||
    url.port === '6543' ||
    env['SPOOLS_DB_TARGET'] !==
      url.username + '@' + url.hostname + ':' + (url.port || '5432') + url.pathname
  ) {
    return undefined
  }

  return url
}
