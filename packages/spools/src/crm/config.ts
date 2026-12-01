import type { CrmConfig } from './config-schema'

/**
 * The config as the browser gets it: without the access list and the
 * automations. Of `access` only `default` is kept, what someone who holds
 * no role may reach (docs/roles.md#access), which the Team page shows.
 */
export type PublicCrmConfig = Omit<CrmConfig, 'access' | 'automations'> & {
  access?: Pick<CrmConfig['access'], 'default'>
}

export function toPublicConfig(cfg: CrmConfig): PublicCrmConfig {
  const { access, automations: _automations, ...rest } = cfg
  return access.default ? { ...rest, access: { default: access.default } } : rest
}
