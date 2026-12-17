import { createFileRoute, Link } from '@tanstack/react-router'

import { AskPanel } from '../components/ask-panel'
import { CodeBlock } from '../components/code-block'
import { CopyPrompt } from '../components/copy-prompt'
import { SpoolBuilder } from '../components/spool-builder'
import { Illustration } from '../illustrations/illustration'
import clientSource from '../landing/client-example.ts?raw'
import { repositoryUrl, siteUrl } from '../site'

const title = 'Spools · A headless backend for custom business apps'

const description =
  'Define records and access rules in TypeScript and JSON. Spools gives your app a typed HTTP API backed by Postgres. Build the interface in any framework.'

export const Route = createFileRoute('/')({
  head: () => ({
    meta: [
      { title },
      { name: 'description', content: description },
      { property: 'og:title', content: title },
      {
        property: 'og:description',
        content: description,
      },
      { property: 'og:type', content: 'website' },
      { property: 'og:url', content: `${siteUrl}/` },
      { name: 'twitter:card', content: 'summary' },
    ],
    links: [{ rel: 'canonical', href: `${siteUrl}/` }],
  }),
  component: Landing,
})

const parts = [
  {
    file: 'spool.config.json',
    title: 'Your business',
    text: 'Objects, fields, pipelines, automations and email sequences.',
  },
  {
    file: 'src/spool.server.ts',
    title: 'Your services',
    text: 'Choose adapters for sign-in, storage and email. Enable the modules your app needs.',
  },
  {
    file: 'src/app',
    title: 'Your code',
    text: 'Hooks, handlers and endpoints of your own.',
  },
] as const

/** What is already engineered. Each line is something the code does: see docs/security.md and docs/architecture.md. */
const foundations = [
  {
    title: 'Staff access',
    text: 'Staff operations check identity and the access list. Roles control which objects people can read or change.',
  },
  {
    title: 'Record scopes',
    text: 'Keep each branch’s work separate. A manager can work across branches when their grants allow it.',
  },
  {
    title: 'Postgres you control',
    text: 'Each object gets a table. Review migrations before deployment and verify row-level security.',
  },
  {
    title: 'Record rules',
    text: 'Enforce unique values, prevent changes to approved records and reserve fields for server code.',
  },
  {
    title: 'Concurrent edits',
    text: 'Send the version you edited. If someone else saved first, your app can show the conflict and keep your draft.',
  },
  {
    title: 'Atomic writes',
    text: 'Create a job and its related records together. If one write fails, the entire batch rolls back.',
  },
] as const

const benefits = [
  {
    illustration: 'adapters',
    title: 'Use the services you already have',
    text: 'Choose sign-in, database, email and file adapters independently. Start locally without service accounts.',
    link: 'See the adapters →',
    slug: 'adapters',
  },
  {
    illustration: 'store',
    title: 'Keep your data in your own database',
    text: 'Records are ordinary tables in your Postgres, so your other software can read them.',
    link: 'Choose a database →',
    slug: 'database',
  },
  {
    illustration: 'agents',
    title: 'Put AI agents to work on your records',
    text: 'Give Swirls workflows and the assistant access through the tool API. Configure which objects they can reach.',
    link: 'Add an assistant →',
    slug: 'swirls',
  },
] as const

// Type-check the displayed example against the starter. A new app keeps its generated types beside the client.
const clientExample = clientSource
  .replace('../../../starter/src/spool.types', './spool.types')
  .trim()

function Landing() {
  return (
    <main id="main-content" className="mx-auto max-w-[68rem] px-5 py-14 md:px-8 md:py-20">
      <div className="grid items-center gap-10 lg:grid-cols-2">
        <div className="min-w-0">
          <h1 className="text-foreground mb-6 text-[clamp(2rem,3.5vw,2.8rem)] leading-[1.12] font-semibold tracking-[-0.035em]">
            A headless backend for custom business apps
          </h1>
          <p className="text-[1.1rem] leading-[1.65]">
            Define your records and who can change them. Spools gives you a typed HTTP API, access
            checks and migrations for your own Postgres database. You build the interface in any
            framework.
          </p>
          <div className="mt-7 flex flex-wrap items-center gap-5 text-[0.95rem]">
            <Link
              to="/docs/$slug"
              params={{ slug: 'quickstart' }}
              className="bg-foreground text-background inline-flex rounded-full px-5 py-3 font-medium no-underline"
            >
              Start building →
            </Link>
            <Link to="/docs">Read the docs</Link>
          </div>
          <CopyPrompt className="mt-7" />
        </div>
        <figure className="hero-spool mx-auto w-full max-w-[34rem]">
          <Illustration name="spool" className="block h-auto w-full" />
          <figcaption className="text-muted -mt-3 text-center font-mono text-xs">
            Your config, services and code behind one API
          </figcaption>
        </figure>
      </div>

      <section className="mt-28 grid items-start gap-10 max-[640px]:mt-18 md:grid-cols-2">
        <div className="min-w-0">
          <h2 className="text-foreground mb-4 text-[1.8rem] leading-[1.25] font-medium tracking-[-0.025em]">
            Build the front end in any framework
          </h2>
          <p className="mb-4 max-w-[44rem] leading-[1.75]">
            The generated client types come from your config. This example lists proposals. When
            someone picks a deal, pass its id and the timestamp they saw to mark it won. A stale
            edit returns HTTP 409 so the app can ask them to review the change.
          </p>
          <Link to="/docs/$slug" params={{ slug: 'front-ends' }} className="text-[0.9rem]">
            Build a front end →
          </Link>
        </div>
        <CodeBlock lang="ts" className="mt-0! mb-0!">
          {clientExample}
        </CodeBlock>
      </section>

      <section className="mt-28 max-[640px]:mt-18">
        <h2 className="text-foreground mb-4 text-[1.8rem] leading-[1.25] font-medium tracking-[-0.025em]">
          From a starter CRM to a job tracker
        </h2>
        <p className="mb-4 max-w-[44rem] leading-[1.75]">
          Start with companies, contacts and deals. Add a job linked to a customer, decide which
          teams can edit it and write a handler that schedules a follow-up. You can{' '}
          <Link to="/docs/$slug" params={{ slug: 'coding-agents' }} hash="moving-from-another-crm">
            import your records
          </Link>{' '}
          from HubSpot, Salesforce or a spreadsheet.
        </p>
        <div
          className="mt-8 mb-6 grid grid-cols-[1fr_auto_1fr_auto_1fr] items-stretch gap-4 max-[640px]:grid-cols-1"
          aria-label="Where to customize a Spool"
        >
          {parts.flatMap((part, index) => [
            ...(index > 0
              ? [
                  <span
                    key={`plus-${part.file}`}
                    className="text-muted self-center max-[640px]:justify-self-center"
                    aria-hidden="true"
                  >
                    +
                  </span>,
                ]
              : []),
            <div key={part.file} className="border-line bg-background-subtle rounded-md border p-5">
              <small className="text-muted mb-[0.6rem] block font-mono">{part.file}</small>
              <strong className="text-foreground block">{part.title}</strong>
              <p className="mt-2 mb-0 text-[0.9rem]">{part.text}</p>
            </div>,
          ])}
        </div>
        <Link to="/docs/$slug" params={{ slug: 'coding-agents' }} className="text-[0.9rem]">
          Build with coding agents →
        </Link>
      </section>

      <section className="mt-28 grid items-start gap-10 max-[640px]:mt-18 md:grid-cols-2">
        <div className="min-w-0">
          <h2 className="text-foreground mb-4 text-[1.8rem] leading-[1.25] font-medium tracking-[-0.025em]">
            Ask for changes in plain English
          </h2>
          <p className="mb-4 max-w-[44rem] leading-[1.75]">
            Open your Spool in Claude Code, Cursor or Codex and say what you need. Most changes are
            a few lines of config you can read, and one command tells your agent what it got wrong.
          </p>
          <Link to="/docs/$slug" params={{ slug: 'quickstart' }} className="text-[0.9rem]">
            Make your first change →
          </Link>
        </div>
        <AskPanel />
      </section>

      <section className="mt-28 max-[640px]:mt-18">
        <h2 className="text-foreground mb-4 text-[1.8rem] leading-[1.25] font-medium tracking-[-0.025em]">
          What the server enforces
        </h2>
        <p className="mb-8 max-w-[44rem] leading-[1.75]">
          Put rules where every client shares them. Your app decides which roles can approve a job,
          what approval means and how the team sees it.
        </p>
        <dl className="border-line m-0 grid border-t border-l sm:grid-cols-2 lg:grid-cols-3">
          {foundations.map((foundation) => (
            <div key={foundation.title} className="border-line border-r border-b p-5">
              <dt className="text-foreground font-medium">{foundation.title}</dt>
              <dd className="m-0 mt-2 text-[0.9rem] leading-[1.6]">{foundation.text}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-6 flex flex-wrap gap-5 text-[0.9rem]">
          <Link to="/docs/$slug" params={{ slug: 'security' }}>
            Read the security guide →
          </Link>
          <Link to="/docs/$slug" params={{ slug: 'architecture' }}>
            See the architecture →
          </Link>
        </div>
      </section>

      <section className="mt-28 grid gap-10 max-[640px]:mt-18 md:grid-cols-3">
        {benefits.map((benefit) => (
          <div key={benefit.slug} className="min-w-0">
            <Illustration name={benefit.illustration} className="block h-auto w-full" />
            <h2 className="text-foreground mb-4 text-[1.15rem] leading-[1.25] font-medium tracking-[-0.025em]">
              {benefit.title}
            </h2>
            <p className="mb-4">{benefit.text}</p>
            <Link to="/docs/$slug" params={{ slug: benefit.slug }} className="text-[0.9rem]">
              {benefit.link}
            </Link>
          </div>
        ))}
      </section>

      <SpoolBuilder />

      <section className="mt-28 max-[640px]:mt-18">
        <h2 className="text-foreground mb-4 text-[1.8rem] leading-[1.25] font-medium tracking-[-0.025em]">
          Run a Spool on your own machine
        </h2>
        <p className="mb-4 max-w-[44rem] leading-[1.75]">
          With Bun 1.4 or later, run these commands to create the project, load demo data and start
          the API on localhost:3000. Development sign-in is for local use only.
        </p>
        <CopyPrompt className="mt-7" />
        <CodeBlock lang="bash" className="mb-0! max-w-[34rem]">
          {'bun create @swirls/spools my-app\ncd my-app\nbun run db:seed\nbun run dev'}
        </CodeBlock>
        <div className="my-7 flex flex-wrap items-center gap-5">
          <Link to="/docs/$slug" params={{ slug: 'quickstart' }} className="text-[0.9rem]">
            Quickstart →
          </Link>
          <Link to="/docs/$slug" params={{ slug: 'deployment' }} className="text-[0.9rem]">
            Deployment guide
          </Link>
          <a href={repositoryUrl} className="text-[0.9rem]">
            Source on GitHub
          </a>
        </div>
        <footer className="text-muted mt-20 flex flex-wrap gap-6 text-[0.85rem]">
          <span className="mr-auto">Spools by ByteSlice</span>
          <Link to="/docs/$slug" params={{ slug: 'api' }}>
            API reference
          </Link>
          <Link to="/docs/$slug" params={{ slug: 'security' }}>
            Security
          </Link>
          <Link to="/docs/$slug" params={{ slug: 'architecture' }}>
            Architecture
          </Link>
        </footer>
      </section>
    </main>
  )
}
