import type { SpoolConfig } from './config-schema'

/**
 * The config as the browser gets it: without the access list and the
 * automations. Of `access` only `default` is kept, what someone who holds
 * no role may reach (docs/roles.md#access), which a front end's team page shows.
 */
export type PublicSpoolConfig = Omit<SpoolConfig, 'access' | 'automations'> & {
  access?: Pick<SpoolConfig['access'], 'default'>
}

export function toPublicConfig(cfg: SpoolConfig): PublicSpoolConfig {
  const { access, automations: _automations, ...rest } = cfg
  return access.default ? { ...rest, access: { default: access.default } } : rest
}
