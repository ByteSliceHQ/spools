import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// What the server does outside its database can't be taken back: an email, a
// workflow, a file handed to the store, a post, the app's own code. A person
// who may not make a change must be refused before any of it, not by the first
// write to the database afterwards (a read-only person's email once went out
// that way, and only its line on the timeline was refused).
//
// This reads the source. Every place such a thing is done is listed below with
// the check that has to come before it in the same function, and the test fails
// when the check comes later, and when a new place is not listed at all: whoever
// adds one says here what settles who may do it.

const src = join(import.meta.dir, '../../src')

/** What counts as reaching outside the database, by how the code spells it. */
const EFFECTS: readonly RegExp[] = [
  /\bsendFromMailbox\(/g,
  /\b(?:email|e)\.send\(/g,
  /\byield\* send\(/g,
  /\bexecuteWorkflow\(/g,
  /\bfromHook\(/g,
  /\bfiles\.(?:createFolder|changeFolder|deleteFolder|changeFile|deleteFile|startUpload|relay|finishUpload|ensureFolders)\(/g,
  /\bensureLibrary\(\)/g,
  // The file store, reached for a portal member through the file module (server/portals.ts).
  /\brecordFiles\.(?:recordFolder|startUpload|finishUpload|openFile)\(/g,
  /\bchat\.(?:forwardSend|createSession|deleteSession)\(/g,
  /\bapiPost\(/g,
  /\btokenRequest\(/g,
  /\bHttpClientRequest\.post\(/g,
  /\btake\(run, now\)/g,
  /\breadPage\(/g,
  /\bsyncAccount\(/g,
  // Work that goes on after whoever started it has gone: nothing checks it again once it is running.
  /\bEffect\.forkDetach\(/g,
  /\brunFork\(/g,
]

type Site = {
  /** The file, from src/. */
  file: string
  /** The top-level declaration the effect is in. */
  within: string
  /** The effect, as the code spells it. */
  effect: RegExp
  /** What must come before it in that declaration, or null when it is settled elsewhere. */
  after: RegExp | null
  /** Where it is settled, when not here, or what the check is. */
  why: string
}

const RECORD = 'the record must be one its changer may write'

const FOLDER =
  'the folder (and so every record whose folder it is in) must be within reach to write'

const BUSINESS =
  'the whole business’s, not a record’s: changed and sent only for someone who can change something (`mustChange`), never for a read-only person'

const NETWORK =
  'a network’s own call, reached only through marketing.ts, whose person-started functions have checked'

const SCHEDULE =
  'the server’s own schedule, started once when the server starts and for nobody: each pass says whose work it is (`asSystem`, or one run’s own scope) before it reads or sends'

const APP = 'the app’s own setting, asked by the framework: it changes nothing for anyone'

const SITES: readonly Site[] = [
  // ── Records ───────────────────────────────────────────────────────────────
  {
    file: 'server/service.ts',
    within: 'createRecord',
    effect: /fromHook\('beforeCreate'/,
    after: /mustWrite\(/,
    why: RECORD,
  },
  {
    file: 'server/service.ts',
    within: 'createRecord',
    effect: /fromHook\('afterCreate'/,
    after: /mustWrite\(/,
    why: RECORD,
  },
  {
    file: 'server/service.ts',
    within: 'updateRecord',
    effect: /fromHook\('beforeUpdate'/,
    after: /mustWrite\(/,
    why: RECORD,
  },
  {
    file: 'server/service.ts',
    within: 'updateRecord',
    effect: /fromHook\(\s*'afterUpdate'/,
    after: /mustWrite\(/,
    why: RECORD,
  },
  {
    file: 'server/service.ts',
    within: 'deleteRecord',
    effect: /fromHook\('beforeDelete'/,
    after: /mustWrite\(/,
    why: RECORD,
  },
  {
    file: 'server/service.ts',
    within: 'deleteRecord',
    effect: /fromHook\('afterDelete'/,
    after: /mustWrite\(/,
    why: RECORD,
  },
  {
    file: 'server/actions.ts',
    within: 'runTarget',
    effect: /fromHook\(/,
    after: /mustWrite\(/,
    why: RECORD,
  },
  {
    file: 'server/actions.ts',
    within: 'startWorkflow',
    effect: /executeWorkflow\(/,
    after: null,
    why: 'only reached through runTarget (the `swirls` kind), which has checked',
  },
  {
    file: 'server/workspace.ts',
    within: 'sendRecordEmail',
    effect: /sendFromMailbox\(/,
    after: /mustWrite\(/,
    why: RECORD,
  },
  {
    file: 'server/workspace.ts',
    within: 'sendRecordEmail',
    effect: /email\.send\(/,
    after: /mustWrite\(/,
    why: RECORD,
  },
  {
    file: 'server/mailbox.ts',
    within: 'sendFromMailbox',
    effect: /apiPost\(/,
    after: null,
    why: 'sends what it is handed from the person’s own mailbox: its caller (sendRecordEmail) has checked the record',
  },
  {
    file: 'server/mailbox.ts',
    within: 'apiPost',
    effect: /HttpClientRequest\.post\(/,
    after: null,
    why: 'the request itself',
  },

  // ── Sequences ─────────────────────────────────────────────────────────────
  {
    file: 'server/campaigns.ts',
    within: 'enroll',
    effect: /take\(run, now\)/,
    after: /\.insert\(SequenceRun/,
    why: 'the enrolment is a row on the record, which the store takes only from someone who may change the record',
  },
  {
    file: 'server/campaigns.ts',
    within: 'runStep',
    effect: /yield\* send\(/,
    after: /getRecord\(objectKey, recordId\)/,
    why: 'the record is read with the access of its run’s own scope: one out of reach stops the run unsent',
  },
  {
    file: 'server/campaigns.ts',
    within: 'send',
    effect: /fromHook\('email\.send'/,
    after: null,
    why: 'the transport itself, called by runStep',
  },
  {
    file: 'server/campaigns.ts',
    within: 'send',
    effect: /e\.send\(/,
    after: null,
    why: 'the transport itself, called by runStep',
  },
  {
    file: 'server/campaigns.ts',
    within: 'tick',
    effect: /take\(run, now\)/,
    after: /withAccess\(scopeOnly\(run\.scope\)\)/,
    why: 'each run is dealt with in its own record’s scope and no other; a run with no standing scope is held',
  },

  // ── Files ─────────────────────────────────────────────────────────────────
  {
    file: 'server/files.ts',
    within: 'listFolder',
    effect: /ensureLibrary\(\)/,
    after: /folderInReach\(/,
    why: 'nothing is made for a caller who is given nothing',
  },
  {
    file: 'server/files.ts',
    within: 'ensureLibrary',
    effect: /files\.ensureFolders\(/,
    after: null,
    why: 'called by listFolder, which has checked',
  },
  {
    file: 'server/files.ts',
    within: 'createFolder',
    effect: /files\.createFolder\(/,
    after: /folderInReach\(parentId, 'write'\)/,
    why: FOLDER,
  },
  {
    file: 'server/files.ts',
    within: 'changeFolder',
    effect: /files\.changeFolder\(/,
    after: /nothingBeneathOutOfReach\(/,
    why: FOLDER,
  },
  {
    file: 'server/files.ts',
    within: 'deleteFolder',
    effect: /files\.deleteFolder\(/,
    after: /nothingBeneathOutOfReach\(/,
    why: FOLDER,
  },
  {
    file: 'server/files.ts',
    within: 'changeFile',
    effect: /files\.changeFile\(/,
    after: /fileInReach\(id, inFolder, 'write'\)/,
    why: FOLDER,
  },
  {
    file: 'server/files.ts',
    within: 'deleteFile',
    effect: /files\.deleteFile\(/,
    after: /fileInReach\(id, inFolder, 'write'\)/,
    why: FOLDER,
  },
  {
    file: 'server/files.ts',
    within: 'recordFolder',
    effect: /files\.ensureFolders\(/,
    after: /This record has no folder yet/,
    why: 'whoever can’t write the record is stopped with nothing made',
  },
  {
    file: 'server/files.ts',
    within: 'plannedPath',
    effect: /fromHook\('files\.location'/,
    after: null,
    why: APP,
  },
  {
    file: 'server/files.ts',
    within: 'startUpload',
    effect: /files\.startUpload\(/,
    after: /mustWrite\(/,
    why: `${FOLDER}, and the record its timeline line goes on`,
  },
  {
    file: 'server/files.ts',
    within: 'relayContent',
    effect: /files\.relay\(/,
    after: /pendingUpload\(/,
    why: 'pendingUpload asks again whether the folder may be added to',
  },
  {
    file: 'server/files.ts',
    within: 'finishUpload',
    effect: /files\.deleteFile\(/,
    after: /pendingUpload\(id, user\)/,
    why: 'only the file its own upload just made, larger than that upload declared: the uploader may have it removed',
  },
  {
    file: 'server/files.ts',
    within: 'finishUpload',
    effect: /files\.finishUpload\(/,
    after: /pendingUpload\(/,
    why: 'pendingUpload asks again whether the folder may be added to',
  },

  // ── The app's own settings ────────────────────────────────────────────────
  { file: 'server/scopes.ts', within: 'Scopes', effect: /fromHook\(/, after: null, why: APP },
  { file: 'server/roles.ts', within: 'Roles', effect: /fromHook\(/, after: null, why: APP },
  {
    file: 'server/integrations.ts',
    within: 'groupsOf',
    effect: /fromHook\(/,
    after: null,
    why: APP,
  },
  {
    file: 'server/integrations.ts',
    within: 'mayManage',
    effect: /fromHook\(/,
    after: null,
    why: APP,
  },
  {
    file: 'server/integrations.ts',
    within: 'accountOf',
    effect: /fromHook\(/,
    after: null,
    why: APP,
  },
  {
    file: 'server/handlers.ts',
    within: 'crmHandler',
    effect: /fromHook\(/,
    after: null,
    why: 'an app’s own server function: the boundary has checked the session',
  },
  {
    file: 'server/handlers.ts',
    within: 'publicHandler',
    effect: /fromHook\(/,
    after: null,
    why: 'an app’s own public function',
  },
  {
    file: 'server/handlers.ts',
    within: 'apiRoute',
    effect: /fromHook\(/,
    after: null,
    why: 'an app’s own endpoint: the boundary has checked the session',
  },
  {
    file: 'server/handlers.ts',
    within: 'publicRoute',
    effect: /fromHook\(/,
    after: null,
    why: 'an app’s own public endpoint',
  },
  {
    file: 'server/handlers.ts',
    within: 'portalRoute',
    effect: /fromHook\(/,
    after: null,
    why: 'an app’s own portal endpoint: the boundary has checked the origins, the token, the rate limits, the account, its role and the roster record first (portalCaller), and the store holds the program to the portal’s fields',
  },

  // ── Portals ───────────────────────────────────────────────────────────────
  {
    file: 'server/portals.ts',
    within: 'startPortalUpload',
    effect: /recordFiles\.startUpload\(/,
    after: /readableRecord\(/,
    why: 'the folder must be one the portal names (folderAllowed), the type and size the route takes, and the record one the member reads; the file module then checks the folder is within reach to write',
  },
  {
    file: 'server/portals.ts',
    within: 'finishPortalUpload',
    effect: /recordFiles\.finishUpload\(/,
    after: /mustBeMember/,
    why: 'only a portal member’s request, and the file module confirms only an upload that member started (`pendingUpload`), into a folder still within reach',
  },
  {
    file: 'server/portals.ts',
    within: 'portalFileLink',
    effect: /recordFiles\.openFile\(/,
    after: /readableRecord\(/,
    why: 'the folder must be one the portal names and the record one the member reads; the file module checks the file is in that folder',
  },
  {
    file: 'server/portals.ts',
    within: 'confirmedByApp',
    effect: /fromHook\(/,
    after: null,
    why: 'reached only from portalCaller, once the token, the role and the roster record are checked; it can only refuse a member, never let one in',
  },
  {
    file: 'server/portals.ts',
    within: 'readPortalFile',
    effect: /recordFiles\.openFile\(/,
    after: /readableRecord\(/,
    why: 'as portalFileLink: a folder the portal names, a record the member reads, and the file asked to be in that folder (`mustBeInFolder`)',
  },
  {
    file: 'server/portals.ts',
    within: 'recordSubfolder',
    effect: /recordFiles\.recordFolder\(/,
    after: null,
    why: 'reached only from startPortalUpload and portalFileLink, after folderAllowed and readableRecord; recordFolder itself refuses a record the member may not change',
  },
  {
    file: 'server/portals.ts',
    within: 'recordSubfolder',
    effect: /files\.ensureFolders\(/,
    after: /recordFolder\(/,
    why: 'a folder inside the record’s own, made only once recordFolder has said the member may change that record',
  },
  {
    file: 'server/handlers.ts',
    within: 'cronRoute',
    effect: /fromHook\(/,
    after: null,
    why: 'an app’s own scheduled endpoint: the boundary has checked the cron secret',
  },

  // ── Connected accounts ────────────────────────────────────────────────────
  {
    file: 'server/integrations.ts',
    within: 'tokenRequest',
    effect: /HttpClientRequest\.post\(/,
    after: null,
    why: 'the request itself',
  },
  {
    file: 'server/integrations.ts',
    within: 'tokenRequest',
    effect: /yield\* send\(/,
    after: null,
    why: 'the request itself',
  },
  {
    file: 'server/integrations.ts',
    within: 'completeAuth',
    effect: /tokenRequest\(/,
    after: /checkOwner\(/,
    why: 'who may connect it is checked before the code is spent',
  },
  {
    file: 'server/integrations.ts',
    within: 'tokenOnce',
    effect: /tokenRequest\(/,
    after: /usableBy\(/,
    why: 'a renewal is asked of the provider only for a connection that is its caller’s to use',
  },
  {
    file: 'server/integrations.ts',
    within: 'tokenOnce',
    effect: /Effect\.forkDetach\(/,
    after: /usableBy\(/,
    why: 'the renewal outlives the request that asked for it, so whether the connection is that caller’s to use is settled before it is started, not while it runs',
  },
  {
    file: 'api/integration-callback.ts',
    within: 'integrationCallbackHandlers',
    effect: /runFork\(/,
    after: /completeAuth\(/,
    why: 'the first read of a mailbox starts only once its connection was made for the person signed in',
  },
  {
    file: 'server/campaigns.ts',
    within: 'startSequences',
    effect: /runFork\(/,
    after: null,
    why: SCHEDULE,
  },
  {
    file: 'server/marketing.ts',
    within: 'startMarketing',
    effect: /runFork\(/,
    after: null,
    why: SCHEDULE,
  },
  {
    file: 'server/sync.ts',
    within: 'startSync',
    effect: /runFork\(/,
    after: null,
    why: SCHEDULE,
  },
  {
    file: 'server/integrations.ts',
    within: 'disconnect',
    effect: /HttpClientRequest\.post\(/,
    after: /changesNothing[\s\S]*mayManage\(/,
    why: 'who may disconnect it, and that they can change anything at all, is checked before the token is revoked',
  },

  // ── Marketing and the assistant ───────────────────────────────────────────
  {
    file: 'server/marketing-networks.ts',
    within: 'postJson',
    effect: /HttpClientRequest\.post\(/,
    after: null,
    why: NETWORK,
  },
  {
    file: 'server/marketing-networks.ts',
    within: 'fromApp',
    effect: /fromHook\(/,
    after: null,
    why: NETWORK,
  },
  {
    file: 'server/marketing.ts',
    within: 'profileSite',
    effect: /executeWorkflow\(/,
    after: /mustChange\(READ_ONLY\)/,
    why: BUSINESS,
  },
  {
    file: 'server/marketing.ts',
    within: 'scanSite',
    effect: /readPage\(/,
    after: /mustChange\(READ_ONLY\)/,
    why: BUSINESS,
  },
  {
    file: 'server/marketing.ts',
    within: 'syncAds',
    effect: /syncAccount\(/,
    after: /mustChange\(READ_ONLY\)/,
    why: BUSINESS,
  },
  {
    file: 'server/marketing.ts',
    within: 'send',
    effect: /executeWorkflow\(/,
    after: null,
    why: 'the sending itself, called by publishPost (which has checked) and by the schedule’s tick',
  },
  {
    file: 'server/marketing.ts',
    within: 'publishPost',
    effect: /yield\* send\(/,
    after: /mustChange\(READ_ONLY\)/,
    why: BUSINESS,
  },
  {
    file: 'server/marketing.ts',
    within: 'tick',
    effect: /yield\* send\(/,
    after: null,
    why: 'a post someone who may change Marketing scheduled, sent with nobody signed in, behind the cron secret',
  },
  {
    file: 'server/marketing.ts',
    within: 'syncAccount',
    effect: /executeWorkflow\(/,
    after: null,
    why: 'one account’s reading, called by syncAds, which has checked',
  },
  {
    file: 'server/assistant.functions.ts',
    within: 'createAssistantSessionFn',
    effect: /chat\.createSession\(/,
    after: /chatOrRefuse/,
    why: 'a chat is used only when its history is the person’s own',
  },
  {
    file: 'server/assistant.functions.ts',
    within: 'deleteAssistantSessionFn',
    effect: /chat\.deleteSession\(/,
    after: /listed\.some\(/,
    why: 'only a chat this person is shown',
  },
  {
    file: 'api/assistant.ts',
    within: 'assistantHandlers',
    effect: /chat\.forwardSend\(/,
    after: /yield\* assistantChat/,
    why: 'a chat is used only when its history is the person’s own',
  },
]

/** A file's top-level declarations, by name: each runs to where the next one starts. */
function declarations(text: string): Map<string, string> {
  const starts = [
    ...text.matchAll(/^(?:export\s+)?(?:async\s+)?(?:const|function|class)\s+([A-Za-z0-9_]+)/gm),
  ]

  return new Map(
    starts.map((match, i) => [
      match[1] ?? '',
      text.slice(match.index, starts[i + 1]?.index ?? text.length),
    ]),
  )
}

const files = ['server', 'api'].flatMap((folder) =>
  readdirSync(join(src, folder))
    .filter((name) => name.endsWith('.ts'))
    .map((name) => `${folder}/${name}`),
)

const sources = new Map(
  files.map((file) => [file, declarations(readFileSync(join(src, file), 'utf8'))]),
)

/** The source with its comments gone, so a check or an effect named in one doesn't count. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

test('every place the server reaches outside its database is listed, with what settles who may', () => {
  const unlisted: string[] = []

  for (const [file, declared] of sources) {
    for (const [within, text] of declared) {
      for (const effect of EFFECTS) {
        const body = code(text)

        for (const found of body.matchAll(effect)) {
          // The call and what follows it, which is what tells one hook from another.
          const call = body.slice(found.index, found.index + 80)

          const listed = SITES.some(
            (site) => site.file === file && site.within === within && site.effect.test(call),
          )

          if (!listed) {
            unlisted.push(`${file}: ${within}: ${found[0]}`)
          }
        }
      }
    }
  }

  expect(unlisted).toEqual([])
})

test('each listed place still exists, and its check comes before it', () => {
  const problems: string[] = []

  for (const site of SITES) {
    const text = code(sources.get(site.file)?.get(site.within) ?? '')
    const at = text.search(site.effect)

    if (at < 0) {
      problems.push(
        `${site.file}: ${site.within}: no ${site.effect.source} any more: take it off the list`,
      )

      continue
    }

    if (site.after === null) {
      continue
    }

    const check = text.search(site.after)

    if (check < 0 || check > at) {
      problems.push(
        `${site.file}: ${site.within}: ${site.after.source} must come before ${site.effect.source} (${site.why})`,
      )
    }
  }

  expect(problems).toEqual([])
})
