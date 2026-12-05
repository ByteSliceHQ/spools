import { createFileRoute, Link } from '@tanstack/react-router'

import { AskPanel } from '../components/ask-panel'
import { CodeBlock } from '../components/code-block'
import { CopyPrompt } from '../components/copy-prompt'
import { SpoolBuilder } from '../components/spool-builder'
import { Illustration } from '../illustrations/illustration'
import { repositoryUrl, siteUrl } from '../site'

const title = 'Spools: The backend for business software you vibe code'

const description =
  'Spools handles sign-in, access rules, data, search, email and files behind one typed API, so your coding agents only write what is specific to your business.'

export const Route = createFileRoute('/')({
  head: () => ({
    meta: [
      { title },
      { name: 'description', content: description },
      { property: 'og:title', content: title },
      {
        property: 'og:description',
        content: 'The open source backend for business software you vibe code.',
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
    text: 'Sign-in, database, files, email and encryption, and the modules you want.',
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
    title: 'Access checked on every request',
    text: 'Every operation and endpoint checks the session and the access list, and lint refuses an endpoint your agent writes without the check.',
  },
  {
    title: 'Typed Postgres tables',
    text: 'Each object is a table in your database, with migrations and row-level security.',
  },
  {
    title: 'Each email sent once',
    text: 'Sequences keep their place through a restart, and two servers never send the same email.',
  },
  {
    title: 'Secrets kept on the server',
    text: 'Tokens are sealed before they are stored, and API keys act as one teammate with that teammate’s access.',
  },
  {
    title: 'Time limits on outside calls',
    text: 'Every call to another service has a time limit, and is retried only when a repeat is safe.',
  },
  {
    title: 'More than 1,300 tests',
    text: 'The server tests run on every database Spools supports.',
  },
] as const

const benefits = [
  {
    illustration: 'adapters',
    title: 'Use the services you already have',
    text: 'Spools runs on Clerk, Supabase, Resend or S3, and you swap one by changing a line.',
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
    text: 'The assistant and your Swirls workflows pass the same checks as your team and write to the same timeline.',
    link: 'Add an assistant →',
    slug: 'swirls',
  },
] as const

/** A front end's side of a Spool. The names are the client's own: see docs/front-ends.md. */
const clientExample = `import { createClient } from '@swirls/spools/client'

import type { SpoolObjects } from './spool.types'

const spool = createClient<SpoolObjects>({ baseUrl: 'https://api.acme.com/api/v1' })

const { rows } = await spool.records('deals').list({
  filters: [{ field: 'stage', op: 'in', value: ['proposal'] }],
  fields: ['title', 'value', 'closeDate'],
})

await spool.records('deals').update(rows[0].id, { stage: 'won' })`

function Landing() {
  return (
    <main id="main-content" className="mx-auto max-w-[68rem] px-5 py-14 md:px-8 md:py-20">
      <div className="grid items-center gap-10 lg:grid-cols-2">
        <div className="min-w-0">
          <h1 className="text-foreground mb-6 text-[clamp(2rem,3.5vw,2.8rem)] leading-[1.12] font-semibold tracking-[-0.035em]">
            The backend for business software you vibe code
          </h1>
          <p className="text-[1.1rem] leading-[1.65]">
            Spools handles sign-in, access rules, data, search, email and files behind one typed
            API, so your coding agents only write what is specific to your business. It is open
            source, and your records stay in your own Postgres.
          </p>
          <CopyPrompt className="mt-7" />
          <div className="my-7 flex flex-wrap items-center gap-5 text-[0.9rem]">
            <Link to="/docs/$slug" params={{ slug: 'quickstart' }}>
              Start by hand →
            </Link>
            <Link to="/docs/$slug" params={{ slug: 'when-to-use' }}>
              When to use Spools
            </Link>
          </div>
        </div>
        <figure className="hero-spool mx-auto w-full max-w-[34rem]">
          <Illustration name="spool" className="block h-auto w-full" />
          <figcaption className="text-muted -mt-3 text-center font-mono text-xs">
            Your config, services and code behind one API
          </figcaption>
        </figure>
      </div>

      <section className="mt-28 max-[640px]:mt-18">
        <h2 className="text-foreground mb-4 text-[1.8rem] leading-[1.25] font-medium tracking-[-0.025em]">
          Describe your business and let your agents build the software
        </h2>
        <p className="mb-4 max-w-[44rem] leading-[1.75]">
          Your agents write three files and Spools runs everything else. A new Spool starts as a
          working CRM, and you turn it into a job tracker, a policy book or an order desk by
          changing the config. You can{' '}
          <Link to="/docs/$slug" params={{ slug: 'coding-agents' }} hash="moving-from-another-crm">
            import your records
          </Link>{' '}
          from HubSpot, Salesforce or a spreadsheet.
        </p>
        <div
          className="mt-8 mb-6 grid grid-cols-[1fr_auto_1fr_auto_1fr] items-stretch gap-4 max-[640px]:grid-cols-1"
          aria-label="What your agents write"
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
          Keep access, data and email safe from agent mistakes
        </h2>
        <p className="mb-8 max-w-[44rem] leading-[1.75]">
          Spools already has the access checks, the data layer and the email sending, with tests.
          When your agent writes something that would skip a check, lint or the server refuses it.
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

      <section className="mt-28 grid items-start gap-10 max-[640px]:mt-18 md:grid-cols-2">
        <div className="min-w-0">
          <h2 className="text-foreground mb-4 text-[1.8rem] leading-[1.25] font-medium tracking-[-0.025em]">
            Build the front end in any framework
          </h2>
          <p className="mb-4 max-w-[44rem] leading-[1.75]">
            Everything a Spool does is one call on its HTTP API. Call it from Next.js, TanStack
            Start, a mobile app or a script, and the client knows the types of your own records.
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
          Run a Spool on your own machine
        </h2>
        <p className="mb-4 max-w-[44rem] leading-[1.75]">
          Give your agent the prompt, or run one command yourself. It starts with demo data and
          needs no accounts.
        </p>
        <CopyPrompt className="mt-7" />
        <CodeBlock lang="bash" className="mb-0! max-w-[34rem]">
          {'bun create @swirls/spools my-app'}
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
