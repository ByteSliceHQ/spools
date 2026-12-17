# Files

A Spool keeps files in folders: the whole drive, a shared library, and a folder for each
record of the objects that ask for one. A front end lists, searches, uploads, renames, moves
and deletes through the `files.*` operations. What files are kept in is an adapter you choose
in `src/spool.server.ts`:

| Adapter                          | Files are kept in                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------ |
| `drive({ blobs: s3Blobs() })`    | Any S3-compatible bucket, with the folders in the Spool's own database                           |
| `drive({ blobs: localBlobs() })` | A disk on the server, with the folders in the Spool's own database                               |
| `flashdrive()`                   | A [FlashDrive](https://flashdrive.space) drive, which also mounts as a folder on macOS and Linux |

Without one, `files.list` answers `problems` that name what is missing, and no listing.

- **The whole drive** is browsed from the top level: `files.list` with `folderId: null`.
- **A record's own folder** is what `files.recordFolder` answers. Give an object a `files`
  section in `spool.config.json` and each of its records gets a folder.

> **Status:** tested against stand-ins for FlashDrive and S3, and against a real disk. None
> of them has been run against a live account yet.

## What a front end calls

Every operation is in the [HTTP API](front-ends.md) at `POST /api/v1/<name>`.

| Operation            | What it does                                                                                                          |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `files.list`         | A folder's contents (`folderId`), or the top level (`null`), with `problems` when files aren't set up                 |
| `files.recordFolder` | A record's own folder (`objectKey`, `recordId`), made the first time it is asked for. `null` when files aren't set up |
| `files.search`       | Files and folders whose names match `q`, across everything the caller can reach                                       |
| `files.createFolder` | A folder inside `parentId`, or at the top level                                                                       |
| `files.rename`       | Renames a file or a folder (`kind`, `id`, `name`)                                                                     |
| `files.move`         | Moves a file or a folder into `to`, or to the top level                                                               |
| `files.delete`       | Deletes a file or a folder                                                                                            |
| `files.startUpload`  | Reserves an upload in a folder and answers where to send the bytes ([How an upload works](#how-an-upload-works))      |
| `files.finishUpload` | Confirms an upload once its bytes are sent. Its `value` is `null` while the store is still working: ask again         |

For a file, `files.rename`, `files.move` and `files.delete` take `from`: the folder the file
is in (`null` for the top level). A Spool with record scopes or role access needs it, because
a file is reached through its folder.

A listing says who added each file and when. A file put in a FlashDrive drive some other way
has no name beside it. A folder that is a record's own says which record it belongs to.

An error a teammate can act on (a name already taken, a folder moved into itself) comes back
as data, `{ ok: false, error }`, with words for staff. The messages are listed under
[Troubleshooting](#troubleshooting).

## A folder per record

```json
"companies": { "files": { "folders": [] } },
"deals":     { "files": { "folders": ["Proposals", "Contracts"], "under": "company" } }
```

- A record's folder is made the first time `files.recordFolder` is asked for it, at `<object's plural label>/<record title>`: `Companies/Acme`.
- `folders` are made inside each record's folder when it is created. Use plain
  names: at most 60 characters, none of `/ \ : * ? " < > |`, no leading or
  trailing dot or space.
- `under` names a relation field. The record's folder is made inside the folder
  of the record that field points to: `Companies/Acme/Website redesign`. A
  record with that field empty gets a folder under its own object's name.
- Two records with the same name each get a folder; the second carries the first
  eight characters of its id.
- An object without `files` has no record folders.

The Spool remembers which folder is a record's by the store's id for it, not its
path. So a record's folder can be renamed or moved in the drive and still opens
from its record; renaming the record does not rename the folder. Deleting a
record leaves its folder in the drive. Deleting a record's folder, in the Spool or
in the drive, is allowed: the record gets a new, empty one the next time its folder
is asked for.

To lay the drive out differently, give your app a `files.location` in
`src/app/extensions.ts`. It is asked once per record, when its folder is made:

```ts
export default defineExtensions({
  files: {
    // A path from the drive's top level. Return "" to keep the default for this record.
    location: ({ objectKey, record }) =>
      objectKey === 'jobs'
        ? `Jobs/${new Date(String(record.createdAt)).getFullYear()}/${record.name}`
        : '',
  },
})
```

When one record hands over to another (a won deal becoming a job), give the new
record the old one's folder with `shareRecordFolder(from, to)` from
`@swirls/spools/extensions`: both then open the same folder.

## The library

A folder at the top of the drive holds files that belong to the business rather
than to one record: price lists, templates, forms. It is made the first time the top
level is listed (`files.list` with `folderId: null`), as "Company files". To rename it or give it folders, add
`files` at the top level of `spool.config.json`:

```json
{
  "files": { "label": "Company files", "folders": ["Templates", "Price lists", "Forms"] }
}
```

It is an ordinary folder: anything can be added to it, and more folders can be
made beside it. `files` can't be used as an object key.

## Setup: a drive of your own

```ts
import { drive, s3Blobs } from "@swirls/spools/files/drive";

files: drive({ blobs: s3Blobs() }),
```

The folders, and the name and place of each file, are rows in the Spool's database
(`file_nodes`). The bytes are in the blob store. After choosing `drive`, run
`bun run gen` and, with `DATABASE_URL` set, `bun run db:push` so the table is there. Back up the database and the
blob store together: either is little use without the other.

### A bucket: `s3Blobs()`

Amazon S3, Cloudflare R2, Supabase Storage, MinIO, or anything else with the S3 API.

```sh
S3_BUCKET=
S3_ACCESS_KEY_ID=
S3_SECRET_ACCESS_KEY=
S3_ENDPOINT=   # e.g. https://<account>.r2.cloudflarestorage.com. Not needed for Amazon S3
S3_REGION=     # needed for Amazon S3 and Supabase
```

- Keep the bucket private. Files are opened by links the server signs, which last five
  minutes.
- The bucket's CORS rules must allow `PUT` with a `content-type` header from your front
  end's address, because browsers send files straight to it.
- Upload links last fifteen minutes. A signed link can't hold the browser to a hash, so an
  upload is checked by its size.
- Settings can be passed as options, or read from variables with other names:
  `s3Blobs({ env: { bucket: "R2_BUCKET" } })`.
- Bun signs with `AWS_SESSION_TOKEN` when it is set, whatever key it is given. Where that
  belongs to another key, unset it.

### A disk: `localBlobs()`

```ts
files: drive({ blobs: localBlobs({ dir: "/data/files" }) }),
```

Files go in `.data/files` unless you name a folder. It suits one server with a disk that
lasts: in Docker, mount a volume. It is refused on Vercel or another serverless host, which has no such disk.

Uploads pass through the server, so its limit on the size of a request applies: 128 MB, which
is Bun's own default (`maxRequestBodySize` on `Bun.serve` in `src/server.ts` changes it). Size and SHA-256 are checked as the file
is written, and a file appears only once all of it is there.

## Setup: FlashDrive

```ts
import { flashdrive } from "@swirls/spools/files/flashdrive";

files: flashdrive(),
```

The folders and files in the Spool are the drive's own, so the team can open the same ones in
Finder, and whatever is put in the drive there is listed by the Spool.

1. In the [FlashDrive Console](https://app.flashdrive.space), create a drive for
   the Spool. Use a separate drive for development and for production.
2. In **Settings → API keys**, create a **Read-write** key for the workspace that
   holds the drive. It is shown once.
3. Set these where the server runs (never in browser code or a repository):

```sh
FLASHDRIVE_API_KEY=
FLASHDRIVE_DRIVE_ID=
# Only if FlashDrive gave you another API address with the key.
# FLASHDRIVE_BASE_URL=https://api.flashdrive.space
```

Until both are set, `files.list` says what is missing. The server logs
whether the feature is on at start-up.

A key belongs to a workspace, not to one drive. The Spool only ever uses the drive
named in `FLASHDRIVE_DRIVE_ID`, but anyone holding the key can reach every drive
in that workspace, so keep the Spool's drives in a workspace of their own if that
matters to you.

To try it without a key, in a clone of the repository, run the stand-in store and point the app at it:

```sh
bun packages/spools/src/testing/fake-file-store.ts 3998
FLASHDRIVE_BASE_URL=http://localhost:3998 FLASHDRIVE_API_KEY=local-fake-key \
  FLASHDRIVE_DRIVE_ID=00000000-0000-4000-8000-000000000000 bun run dev
```

Every request tells the store about its caller, as FlashDrive's own SDK does:
`Flashdrive-Client: spools/1.1.2` and `Flashdrive-Write-Protocol: server-v1`.
The version is the FlashDrive client contract this code was written against, not
the Spool's own version. The store refuses a request from a client older than its
minimum, and a write that doesn't name the write protocol, with "This client
version is no longer supported". If it refuses this client under its own name,
the request is sent again exactly as the SDK would send it, and the server log
says so.

## How an upload works

1. The front end reads the file and computes its SHA-256.
2. `files.startUpload` (`folderId`, `name`, `sizeBytes`, `sha256`) checks the session,
   reserves the upload with the store in the chosen folder, and answers where to send that
   one file.
3. With a bucket or FlashDrive, the browser sends the bytes **straight to the store** with a
   link signed for it. They do not pass through the Spool server, so a host's request-size
   limit (4.5 MB on Vercel) does not apply. With a disk, or when FlashDrive asks for it, the
   browser sends them to `/api/files/uploads/<id>`, which checks the session and passes them
   on.
4. `files.finishUpload` asks the store to confirm. Until then the file is in no listing. An
   upload started with `record` (`objectKey`, `recordId`) is noted on that record's timeline.

The store's key never reaches the browser, only a link that is good for one upload and
expires in minutes. An upload that is started and never finished is removed after a day.

### A declared type

An upload may say what it is (`contentType` on `files.startUpload`: "image/jpeg"). The declared type is passed to the file store (`contentType` on `FileStore.startUpload`). What
each does with it:

| Store                     | The declared type                                                                                                                                                           |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `drive` with `s3Blobs`    | Sent as the upload's `content-type` header, and given to the presigned PUT. Bun signs only the host of a presigned URL, so the bucket does not refuse a PUT of another type |
| `drive` with `localBlobs` | Not used: a disk takes uploads through this server                                                                                                                          |
| `flashdrive`              | Not passed: FlashDrive tells a file's type from its name. Name the file with the extension the route accepts                                                                |

Whatever the store does, check the type your route takes on the server before anything is
reserved; the Spool serves a file by its extension, never by what its uploader said it was.

#### The stored size at finish

A quota of your own (`consumeLimit`) counts an upload from its declared size, so the Spool must
know that what the store kept is no larger. Each store, at `finishUpload`:

| Store                                      | How the stored size is checked                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `drive` (`s3Blobs`, or any `blobs`)        | The adapter checks it itself: it asks the bucket for the object (`stat`, a HEAD) and refuses, and deletes, an object whose size differs from the declared size. A failed `stat` fails the finish and leaves the upload open to finish again. It reports no size to the Spool (a store that checks sizes itself says nothing).                                                    |
| `flashdrive`                               | After the upload is `accepted`, the adapter reads the document (`GET /v1/drives/<drive>/documents/<id>`) and reports its `source_bytes`. FlashDrive stores a file with its size as soon as its bytes are stored, so the size is there at finish. A failed read fails the finish (`upload_size_unavailable`) and leaves the upload open to finish again; the file is not deleted. |
| A store of your own whose answer is `null` | The store can't say: the upload is kept. Don't count a quota from a store that can't say.                                                                                                                                                                                                                                                                                        |

A larger stored file than declared is refused (`upload_size_mismatch`) and deleted, for anyone.

## How a file is opened

Through `GET /api/files/<id>`, which checks the Spool session. A bucket and FlashDrive get a
redirect to a link for that one file. A disk gets the bytes. In a Spool with record scopes
or role access the address also says which folder the file is in (`?folder=<id>`, empty for
the top level), and the file is opened only from a folder within reach.

Anyone on the team can upload anything, and a page opened from the Spool's own address could
act as whoever opened it. So only PNG, JPEG, GIF, WebP and PDF are shown in the browser, told
by the file's extension. Everything else is downloaded, HTML and SVG included, and what the
uploader's browser said a file was is never repeated.

## What the database holds

| Table            | What it is                                                           |
| ---------------- | -------------------------------------------------------------------- |
| `record_folders` | Which folder is a record's own                                       |
| `file_uploads`   | A file on its way in, until the store confirms it                    |
| `file_nodes`     | With `drive`: the folders and files, and where each file's bytes are |

## Limits

|                                  |                                                                |
| -------------------------------- | -------------------------------------------------------------- |
| One file added through the Spool | 1 GB, or the server's request limit with a disk                |
| Shown in one folder              | The first 1,000 folders and 1,000 files                        |
| Search results                   | The first 200 files                                            |
| A FlashDrive drive               | 500,000 files, 1 TB, folders 64 levels deep, 10 GB in one file |

With FlashDrive, a deleted file stays in the store's trash for an hour. With `drive`,
deleting is for good. Deleting a folder deletes everything in it.

Two servers adding files with the same name to the same folder at the same moment can end up
with two of that name. Folders, and moves, are settled between them.

## Who can see what

The `files.*` operations and `/api/files/*` make the same checks whoever calls. A read-only
[API key](security.md#the-http-api) can list and search files, and its first look does not
make the library's folders.

Anyone who may use the Spool can see, add, rename, move and delete every file, as they can
notes and tasks, unless [role access](roles.md#access) or [record scopes](#with-record-scopes)
say otherwise. Folders give no separate permissions: a record's folder is the record's.
Whoever can open a FlashDrive drive, or holds a key to the bucket, can read every file in it.

### With role access

A role's [`access`](roles.md#access) reaches a record's files as it reaches the record. The
Spool checks it for every folder and file it is asked about, before the file store is asked to
do anything.

| The role, for the record's object | In the record's folder, and every folder inside it                                                                                                                                                                                      |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Edits it                          | Everything, as before                                                                                                                                                                                                                   |
| Only reads it (`readOnly`)        | Lists, searches, opens and downloads. Adds, renames, moves and deletes nothing, makes no folder for a record that has none, and shares none with another record: each is refused in words ("You can look at jobs but not change them.") |
| Doesn't see it (`deny`)           | Nothing: the folder isn't listed, searched or opened, and a change to it is told it isn't there                                                                                                                                         |

- **A folder inside another record's folder is that record's too.** A deal's folder made
  inside its company's (`files.under`) is read-only to someone who only reads companies,
  whatever they may do with deals, as it is out of reach to someone a scope keeps the company
  from. Lay the folders out apart (`files.location`) where that is not what you want.
- **A folder that holds record folders** ("Companies") is renamed, moved or deleted only by
  someone who may change every record whose folder is inside it.
- **A file is reached through the folder it is in** (the link carries it), never by its id
  alone, for anyone role access keeps something from.
- **A role that may change no record** (`"readOnly": true`) changes nothing in the shared
  library or in a folder the team made either ("You can look at these files, but not change
  them."), as a read-only person with record scopes changes nothing.
- The server refuses each change itself. A front end can leave out controls for what can't
  be changed with `pageReach` from `@swirls/spools/state`.

### With record scopes

In a Spool with [record scopes](security.md#record-scopes) the file store still knows
nothing of them, so the Spool checks every folder and file it is asked about.

| What                                                      | Whose it is                                                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| A scoped record's folder, and everything under it         | Its record's scope. Anyone else is told it isn't there: listed, searched, opened or changed                                    |
| A shared object's record's folder                         | Everyone's                                                                                                                     |
| The library, and folders the team made outside a record   | Everyone's                                                                                                                     |
| A file                                                    | The folder it is in. It is opened, renamed, moved and deleted through that folder (the link carries it), never by its id alone |
| A deleted record's folder                                 | Still its scope's: the folder and files stay in the store, and the row that says whose they were is kept                       |
| A folder from before scopes were on, whose record is gone | Nobody's, so everyone's: nothing says whose it was. Move or remove these before turning scopes on                              |

- **Someone who only reads** opens and searches what they can reach and changes nothing:
  no upload, new folder, rename, move or delete, in a record's folder or a shared one. The
  server refuses each change itself. Someone who writes some scopes and only reads others is
  refused folder by folder.
- **A record's folder is made by someone who can change the record.** A person who only
  reads a record with no folder yet is told it has none.
- **Every record's folder carries part of the record's id** (`Companies/Acme (1f0c9a2e)`),
  so a name never says whether another scope has a record called the same, and a new record
  never takes over a folder another left.
- **A shared folder that holds other scopes' record folders** ("Companies") can be renamed,
  moved or deleted only by someone who can change every record whose folder is inside it.
  The number beside it counts what the reader can see inside, not what the store holds; a
  listing of more than 50 folders shows no counts to someone who can't reach every record.
- **Search** returns files in folders the reader can reach. "And more" is only said when
  nothing the store found was held back. The store returns its first 200 matches whoever
  asks, so a search that mostly matches other scopes' files can miss some of the reader's
  own: search for more of the name.
- **A folder is never without an owner while it is made.** The row that says whose it is,
  is written before the folder, and learns the folder's id after. If the server stops in
  between, the row still owns the folder by its path, and the next call for the record's
  folder finishes the work. Renaming or moving the parent folder in the store itself during that
  moment is the one thing that can part them.
- Anyone with access to the store itself (the FlashDrive drive, the bucket) reads all of
  it, whatever their scope in the Spool.

## Troubleshooting

| What you see                                                   | What it means                                                                                                                                                                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Files aren't set up yet"                                      | The list under it names what is missing                                                                                                                                                                                         |
| "The file store refused this Spool's key"                      | The key is wrong, was revoked, may not write, or doesn't reach this drive or bucket                                                                                                                                             |
| "AWS_SESSION_TOKEN is set, for another key than this bucket's" | Bun would sign with it. Unset it, or use the key it belongs to                                                                                                                                                                  |
| "The file store could not use its disk"                        | The server can't write to the folder files are kept in. The log has the reason                                                                                                                                                  |
| "The file changed while it was being added"                    | What arrived isn't what the browser described. Add the file again                                                                                                                                                               |
| "A folder can't be moved into itself"                          | The destination is the folder, or is inside it                                                                                                                                                                                  |
| "The file store needs a newer client than this Spool speaks"   | FlashDrive has raised its minimum client version past the one this code states (`STORE_CONTRACT` in `packages/spools/src/adapters/files/flashdrive/client.ts`). Update the Spool; the server log names the minimum it asked for |
| "Something with that name is already there"                    | A folder or file in that place already has the name                                                                                                                                                                             |
| "That changed while you were looking at it"                    | Someone else renamed, moved or replaced it. Try again                                                                                                                                                                           |
| "That is no longer in the file store"                          | It was deleted or moved out of reach in the drive. Reload the folder                                                                                                                                                            |
| "The file store is full"                                       | The disk is full, or the FlashDrive plan is used up                                                                                                                                                                             |
| "The upload was interrupted"                                   | The connection dropped while the bytes were going. Add the file again                                                                                                                                                           |
| "The file store is still working on this file"                 | The store took longer than usual to confirm. Reload the folder in a moment                                                                                                                                                      |

## Design note on retained revisions

A file id alone cannot preserve an approved revision. A user can move a file, remove it or delete its containing folder recursively. The current FileStore contract cannot pin a byte generation against those actions. Spools therefore makes no immutable-history guarantee.

An optional module would need a storage adapter that can pin and read an immutable generation and release it only after retention expires. Store bytes in that adapter and keep an append-only metadata row with the scoped parent record, series, generation, parent revision, author and timestamp. A separate selection row would compare its previous revision and series before changing. Authorize the parent again on every list, download and selection, and verify that the proposed version belongs to that series. A list would select metadata alone.

Database bytes can share a transaction with the revision and simplify recovery for small files. They enlarge backups and compete with record queries. External storage requires tests for interrupted upload, orphan cleanup, concurrent selection, cross-record reads, moves, folder deletion and the last retained reference. Until an adapter supports those tests, keep retention and selection in the application's own module.
