// Loaded only in the Prisma subprocess. Pin the verified URL over app defaults
// without publishing credentials in the operating system's process list.
const url = process.env['DATABASE_URL']

if (!url) {
  process.exit(1)
}

process.argv.push('--db', url)
