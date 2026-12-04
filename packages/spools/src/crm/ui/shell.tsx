import { Link, useRouter, useRouterState } from '@tanstack/react-router'
import {
  BarChart3,
  CheckSquare,
  ChevronDown,
  FileText,
  FolderOpen,
  Home,
  Mail,
  Megaphone,
  MessageCircle,
  Moon,
  PanelLeft,
  Plug,
  Users,
  Search,
  Star,
  Sun,
  Workflow,
} from 'lucide-react'
import {
  type ComponentType,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react'

import type { PublicCrmConfig } from '../config'
import { orderNav, pagesFor } from '../layouts'
import { requestedScopes } from '../mailbox'
import { hiddenObjects, type ObjectAccess } from '../roles'
import type { ScopeSession } from '../scopes'
import { AlertsProvider } from './alerts'
import { useAuth } from './auth'
import { GuideHelp, type GuideProgress, GuideProvider } from './guides'
import { iconNamed, ObjectIcon } from './icons'
import { cx, IconButton, Kbd } from './kit'
import { MailboxDialog } from './mailbox'
import { SearchPalette } from './search'
import { searchIndex, switchScope } from './session'
import { useSidebarEntries } from './slots'

type Favorite = { objectKey: string; recordId: string; title: string }
type Theme = 'light' | 'dark'

const ShellContext = createContext<{
  openPalette: () => void
  sidebarOpen: boolean
  toggleSidebar: () => void
  /** Where a page with a sidebar of its own puts it; null while the sidebar is hidden or is the CRM's. */
  panel: HTMLElement | null
} | null>(null)

/** The frame a CRM page sits in: its sidebar and search. Null outside the shell. */
export const useShell = () => useContext(ShellContext)

/**
 * Pages whose own list takes the place of the CRM's navigation in the sidebar,
 * the way a chat app's sidebar is its conversations. The page fills
 * `useShell().panel` (with a way back to the CRM in it); the header and the
 * footer stay the shell's.
 */
const OWN_SIDEBAR = new Set(['/assistant'])

/** Position of each object in the config: decides its icon colour everywhere. */
export const objectIndex = (config: PublicCrmConfig, key: string) =>
  Math.max(0, Object.keys(config.objects).indexOf(key))

/** Below this width the sidebar opens over the page instead of beside it. */
const NARROW = '(max-width: 767px)'

/** The CRM frame: sidebar navigation, theme, and search (Cmd+K). */
export function CrmShell({
  config,
  user,
  favorites,
  dueTasks,
  guides,
  scopes,
  roles,
  access,
  children,
}: {
  config: PublicCrmConfig
  user: { name: string; email: string }
  favorites: Favorite[]
  dueTasks: number
  /** The record scopes this person may switch between, in a Spool that has them (src/crm/scopes.ts). */
  scopes?: ScopeSession | null
  /** What this person has seen of the guides (src/crm/guides.ts). */
  guides: GuideProgress
  /** The roles this person holds, and whether they set other people's (src/crm/roles.ts). */
  roles?: { held: string[]; admin: boolean } | undefined
  /** The objects their roles keep from them, and the ones they only read (src/crm/roles.ts `objectAccess`). */
  access?: ObjectAccess | null | undefined
  children: ReactNode
}) {
  const { AccountButton } = useAuth()
  const router = useRouter()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [mailboxOpen, setMailboxOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [theme, setTheme] = useState<Theme>('light')
  const [narrow, setNarrow] = useState(false)
  const [panel, setPanel] = useState<HTMLElement | null>(null)

  // Restore the saved theme (or follow the system) once we're in the browser.
  useEffect(() => {
    const saved = window.localStorage.getItem('crm-theme')

    if (saved === 'light' || saved === 'dark') {
      setTheme(saved)
    } else if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
      setTheme('dark')
    }

    // On a phone the sidebar would take most of the screen: it starts closed, whatever was chosen on a desk.
    const isNarrow = window.matchMedia(NARROW).matches
    setNarrow(isNarrow)
    setSidebarOpen(!isNarrow && window.localStorage.getItem('crm-sidebar') !== 'closed')
    // Fetch what search matches against once the page has settled, so the first search is instant.
    const timer = setTimeout(() => void searchIndex.refresh().catch(() => undefined), 1500)
    return () => clearTimeout(timer)
  }, [])

  // Choosing a page on a phone puts the sidebar away again. So does choosing a chat,
  // which changes only what follows the "?".
  const path = useRouterState({ select: (s) => s.location.pathname })
  const address = useRouterState({ select: (s) => s.location.href })

  // Runs when the page changes.
  useEffect(() => {
    if (window.matchMedia(NARROW).matches) {
      setSidebarOpen(false)
    }
  }, [address])

  const ownSidebar = OWN_SIDEBAR.has(path)

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    setTheme(next)
    window.localStorage.setItem('crm-theme', next)
  }

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((open) => {
      if (!window.matchMedia(NARROW).matches) {
        window.localStorage.setItem('crm-sidebar', open ? 'closed' : 'open')
      }

      return !open
    })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((open) => !open)
      }
    }

    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  const shell = useMemo(
    () => ({ openPalette: () => setPaletteOpen(true), sidebarOpen, toggleSidebar, panel }),
    [sidebarOpen, toggleSidebar, panel],
  )

  const openPalette = useCallback(() => setPaletteOpen(true), [])

  // A guide started from Help on a phone needs the page, which the sidebar is covering.
  const clearForGuide = useCallback(() => {
    if (window.matchMedia(NARROW).matches) {
      setSidebarOpen(false)
    }
  }, [])

  // What this person's roles leave out of the sidebar.
  // And the objects their roles keep from them altogether (docs/roles.md#access).
  const hidden = [...hiddenObjects(config, roles?.held ?? []), ...(access?.hidden ?? [])]
  const entries = useSidebarEntries(Object.keys(config.objects), hidden)

  // The links above the records: the CRM's own pages, the Spool's (`ui.pages`), and those
  // modules and the app add, in the order and with the omissions `ui.nav` asks for.
  const nav = orderNav<NavItem>(config, [
    { id: 'home', to: '/', exact: true, icon: Home, label: 'Home' },
    { id: 'tasks', to: '/tasks', icon: CheckSquare, label: 'Tasks', badge: dueTasks },
    { id: 'notes', to: '/notes', icon: FileText, label: 'Notes' },
    { id: 'files', to: '/files', icon: FolderOpen, label: 'Files' },
    { id: 'reports', to: '/reports', icon: BarChart3, label: 'Reports' },
    { id: 'workflows', to: '/workflows', icon: Workflow, label: 'Workflows' },
    ...(config.marketing
      ? [{ id: 'marketing', to: '/marketing', icon: Megaphone, label: 'Marketing' }]
      : []),
    { id: 'integrations', to: '/integrations', icon: Plug, label: 'Integrations' },
    ...(config.roles && roles?.admin
      ? [{ id: 'team', to: '/team', icon: Users, label: 'Team' }]
      : []),
    ...pagesFor(config, roles?.held ?? []).map((page) => ({
      id: `pages.${page.key}`,
      to: `/pages/${page.key}`,
      icon: iconNamed(page.icon),
      label: page.label,
    })),
    ...entries.map((entry) => ({
      id: `entry.${entry.key}`,
      to: entry.to,
      label: entry.label,
      slot: entry.key,
      icon: entry.icon,
    })),
  ])

  return (
    <ShellContext value={shell}>
      <div className={cx('crm flex h-screen overflow-hidden', theme === 'dark' && 'dark')}>
        <AlertsProvider>
          <GuideProvider
            config={config}
            who={user.email}
            progress={guides}
            searchOpen={paletteOpen}
            openSearch={openPalette}
            onStart={clearForGuide}
          >
            {sidebarOpen && narrow && (
              <button
                type="button"
                aria-label="Close sidebar"
                onClick={toggleSidebar}
                className="fixed inset-0 z-40 bg-black/35"
              />
            )}
            {sidebarOpen && (
              <aside
                data-guide="sidebar"
                className={cx(
                  'flex shrink-0 flex-col border-r border-c-line bg-c-panel',
                  narrow
                    ? 'fixed inset-y-0 left-0 z-50 w-[260px] shadow-2xl'
                    : ownSidebar
                      ? 'w-[260px]'
                      : 'w-[220px]',
                )}
              >
                <div className="flex h-11 items-center gap-2 px-3">
                  <span className="bg-c-accent flex size-5 items-center justify-center rounded-md text-[11px] font-bold text-white">
                    {config.app.name.charAt(0).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold">
                    {config.app.name}
                  </span>
                  <IconButton label="Hide sidebar" className="size-6" onClick={toggleSidebar}>
                    <PanelLeft className="size-3.5" />
                  </IconButton>
                </div>

                {scopes && scopes.held.length > 1 && (
                  <div className="px-3 pb-2">
                    <select
                      aria-label={config.scopes?.label ?? 'Scope'}
                      data-scope-switcher=""
                      className="border-c-line2 h-7 w-full rounded-lg border bg-transparent px-2 text-xs font-medium"
                      value={scopes.active ?? '*'}
                      onChange={(event) => {
                        // Everything this tab remembered goes before anything is asked for again.
                        switchScope(event.target.value === '*' ? null : event.target.value)
                        void router.invalidate()
                      }}
                    >
                      {scopes.held.map((scope) => (
                        <option key={scope.key} value={scope.key}>
                          {scope.label}
                        </option>
                      ))}
                      <option value="*">
                        All {(config.scopes?.labelPlural ?? 'scopes').toLowerCase()}
                      </option>
                    </select>
                  </div>
                )}

                {scopes && !scopes.canWrite && (
                  <p className="text-c-fg3 px-3 pb-2 text-[11px]" data-scope-read-only="">
                    Read-only: you can look at these records, but not change them.
                  </p>
                )}

                {ownSidebar ? (
                  <div ref={setPanel} className="flex min-h-0 flex-1 flex-col" />
                ) : (
                  <>
                    <div className="px-2 pb-2">
                      <button
                        type="button"
                        onClick={() => setPaletteOpen(true)}
                        data-guide="nav-search"
                        className="border-c-line2 bg-c-raised text-c-fg2 hover:text-c-fg flex h-7 w-full items-center gap-2 rounded-lg border px-2"
                      >
                        <Search className="size-3.5" />
                        <span className="flex-1 text-left">Search</span>
                        <Kbd>⌘K</Kbd>
                      </button>
                    </div>

                    <nav className="flex-1 overflow-y-auto px-2 pb-3">
                      {nav.map((item) => (
                        <NavLink key={item.id} {...item} />
                      ))}

                      {favorites.length > 0 && (
                        <Section title="Favorites" anchor="nav-favorites">
                          {favorites.map((f) => (
                            <Link
                              key={`${f.objectKey}:${f.recordId}`}
                              to="/$object/$id"
                              params={{ object: f.objectKey, id: f.recordId }}
                              className={navItem}
                              activeProps={navActive}
                            >
                              <Star
                                className="size-3.5 shrink-0 text-amber-500"
                                fill="currentColor"
                                strokeWidth={0}
                              />
                              <span className="truncate">{f.title}</span>
                            </Link>
                          ))}
                        </Section>
                      )}

                      <Section title="Records" anchor="nav-records">
                        {Object.entries(config.objects).map(([key, obj], i) =>
                          // A role's sidebar leaves some out. Their lists are still there, by search and by link.
                          hidden.includes(key) ? null : (
                            <Link
                              key={key}
                              to="/$object"
                              params={{ object: key }}
                              data-guide={`nav:${key}`}
                              className={navItem}
                              activeProps={navActive}
                            >
                              <ObjectIcon icon={obj.icon} index={i} />
                              <span className="truncate">{obj.labelPlural}</span>
                            </Link>
                          ),
                        )}
                      </Section>
                    </nav>
                  </>
                )}

                <div className="border-c-line relative flex items-center gap-1.5 border-t px-3 py-2">
                  <AccountButton scopes={requestedScopes()} />
                  <div className="min-w-0 flex-1 leading-tight">
                    <div className="truncate font-medium">{user.name}</div>
                    <div className="text-c-fg3 truncate text-[11px]">{user.email}</div>
                  </div>
                  <GuideHelp />
                  <IconButton
                    label="Your mailbox"
                    className="size-6"
                    data-guide="mailbox"
                    onClick={() => setMailboxOpen(true)}
                  >
                    <Mail className="size-3.5" />
                  </IconButton>
                  <IconButton
                    label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                    className="size-6"
                    data-guide="theme"
                    onClick={toggleTheme}
                  >
                    {theme === 'dark' ? (
                      <Sun className="size-3.5" />
                    ) : (
                      <Moon className="size-3.5" />
                    )}
                  </IconButton>
                </div>
              </aside>
            )}

            {/* Focusable from code only: a guide that ends hands the keyboard back to the page. */}
            <main
              tabIndex={-1}
              className="bg-c-bg relative flex min-w-0 flex-1 flex-col overflow-hidden outline-none"
            >
              <LoadingBar />
              {children}
            </main>

            {paletteOpen && (
              <SearchPalette
                config={config}
                favorites={favorites}
                onClose={() => setPaletteOpen(false)}
              />
            )}
            <MailboxDialog open={mailboxOpen} onClose={() => setMailboxOpen(false)} />
          </GuideProvider>
        </AlertsProvider>
      </div>
    </ShellContext>
  )
}

const navItem = 'flex h-7 items-center gap-2 rounded-lg px-2 text-c-fg hover:bg-c-hov'
const navActive = { className: 'bg-c-hov font-medium' }

/** A link of the sidebar above the records. `id` is what `ui.nav` knows it by. */
type NavItem = {
  readonly id: string
  readonly to: string
  readonly label: string
  readonly icon?: ComponentType<{ className?: string; strokeWidth?: number }> | undefined
  readonly badge?: number
  readonly exact?: boolean
  /** The key of an entry a module or the app added (`sidebar` in src/spool.ui.ts). */
  readonly slot?: string
}

function NavLink({ to, icon: Icon, label, badge, exact, slot }: NavItem) {
  return (
    <Link
      to={to}
      activeOptions={{ exact: exact ?? false }}
      data-guide={`nav:${to === '/' ? 'home' : to.slice(1)}`}
      data-slot={slot === undefined ? undefined : `sidebar:${slot}`}
      className={navItem}
      activeProps={navActive}
    >
      {Icon ? (
        <Icon className="text-c-fg2 size-3.5 shrink-0" strokeWidth={2} />
      ) : (
        <span className="size-3.5 shrink-0" />
      )}
      <span className="flex-1 truncate">{label}</span>
      {!!badge && (
        <span className="bg-c-accent rounded-md px-1 text-[10px] font-semibold text-white tabular-nums">
          {badge}
        </span>
      )}
    </Link>
  )
}

/**
 * A thin bar across the top of the page while the next one is being fetched, so
 * a click is answered at once. It waits a moment first: most pages arrive sooner.
 */
function LoadingBar() {
  const loading = useRouterState({ select: (s) => s.isLoading })
  const [shown, setShown] = useState(false)

  useEffect(() => {
    if (!loading) {
      setShown(false)
      return undefined
    }

    const timer = setTimeout(() => setShown(true), 120)
    return () => clearTimeout(timer)
  }, [loading])

  if (!shown) {
    return null
  }

  return (
    <div
      role="progressbar"
      aria-label="Loading"
      className="pointer-events-none absolute inset-x-0 top-0 z-20 h-0.5 overflow-hidden"
    >
      <div className="crm-loading-bar bg-c-accent h-full w-1/3" />
    </div>
  )
}

function Section({
  title,
  anchor,
  children,
}: {
  title: string
  anchor: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(true)
  return (
    <div className="mt-4" data-guide={anchor}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="text-c-fg3 hover:text-c-fg2 flex h-6 w-full items-center gap-1.5 rounded-lg px-2 text-xs font-medium"
      >
        <ChevronDown className={cx('size-3 transition-transform', !open && '-rotate-90')} />
        {title}
      </button>
      {open && <div className="mt-0.5 space-y-px">{children}</div>}
    </div>
  )
}

/**
 * The bar at the top of every CRM page: icon and title (or custom `left` content)
 * on the left, page actions and the assistant on the right.
 */
export function TopBar({
  icon,
  title,
  left,
  ask = true,
  flat,
  children,
}: {
  icon?: ReactNode
  title?: string
  left?: ReactNode
  /** The link to the assistant. The assistant's own page leaves it out. */
  ask?: boolean
  /** No line under the bar, for a page that reads as one surface. */
  flat?: boolean
  children?: ReactNode
}) {
  const shell = useContext(ShellContext)
  return (
    <header
      className={cx(
        'flex h-11 shrink-0 items-center gap-2 px-3',
        !flat && 'border-b border-c-line',
      )}
    >
      {shell && !shell.sidebarOpen && (
        <>
          <IconButton label="Show sidebar" data-guide="show-sidebar" onClick={shell.toggleSidebar}>
            <PanelLeft className="size-3.5" />
          </IconButton>
          <IconButton label="Search" data-guide="open-search" onClick={shell.openPalette}>
            <Search className="size-3.5" />
          </IconButton>
        </>
      )}
      {left ?? (
        <div className="flex min-w-0 items-center gap-2 font-medium">
          {icon}
          <span className="truncate">{title}</span>
        </div>
      )}
      <div className="ml-auto flex items-center gap-1.5">
        {children}
        {ask && (
          <Link
            to="/assistant"
            data-guide="ask"
            className="border-c-line2 hover:bg-c-hov inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 font-medium"
          >
            <MessageCircle className="size-3.5" /> Ask
          </Link>
        )}
      </div>
    </header>
  )
}
