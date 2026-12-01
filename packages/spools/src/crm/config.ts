import type { CrmConfig } from './config-schema'

/** The config as the browser gets it: without the access list, the automations and the portals. */
export type PublicCrmConfig = Omit<CrmConfig, 'access' | 'automations' | 'portals'>

export function toPublicConfig(cfg: CrmConfig): PublicCrmConfig {
  const { access: _access, automations: _automations, portals: _portals, ...rest } = cfg
  return rest
}
