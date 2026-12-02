/**
 * What a module is written with: the contract it fills in, its settings and
 * its private tables. A module's server code also imports
 * `@swirls/spools/extensions` (the framework as promises, `moduleTables`), and
 * its browser half `@swirls/spools/ui/slots`. See docs/modules.md.
 */
export {
  type ActionInput,
  type AutomationInput,
  defineModule,
  defineModuleSettings,
  type FieldInput,
  type GuideInput,
  type Json,
  type ModuleConfig,
  type ModuleDefinition,
  type ModuleSettings,
  type ModuleTable,
  moduleTable,
  type ObjectExtension,
  type ObjectInput,
  type CodePath,
  type ConfigPathsOf,
  type RoleInput,
  type RouteClaim,
  type SpoolModule,
} from './crm/modules'
export * as table from './server/store/table'
