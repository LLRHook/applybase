# Applybase

Track applications and review follow-ups locally. Use **Node.js 24** with npm. Run these commands from the `app` directory. The workspaces share one lockfile.

## Set up and run

1. Install the locked dependencies with `npm ci`. With a populated npm cache, `npm ci --offline --no-audit --no-fund` works offline.
2. For an existing installation, stop writers and take a consistent SQLite backup before migrating. Choose the database with `DATABASE_PATH` or use the default `data/jobsearch.db`. Relative paths resolve from `app`.
3. Run `npm run db:migrate`. This creates missing tables and backfills duplicate keys in batches. Rerun the command if interrupted. Keep the migration files with the app.
4. Run `npm test` and `npm run build`. For development, run `npm run dev` and open `http://localhost:62279`. To serve the built client and API together, use `npm run start -w @jobsearch/server` on port 44455. Use a trusted local environment.

In **Follow-ups**, review overdue and current reminders. Snooze moves a reminder to tomorrow on the browser’s calendar. Clear marks it done and keeps the application. Change its date or uncheck Done on the application detail page. The dashboard previews five entries and links to the full inbox.

## Review a Jobber shortlist

In JobberTheHunt, pin up to three public listings, open **Compare**, and choose **Save shortlist**. In Applybase, open **Add Application → Open a Jobber shortlist** and select that JSON file. The preview stays in the tab. Jobber shortlists are a distinct format from the application transfers below.

- **Use this role** copies the title, employer, link and work arrangement into a draft. Inspect each field. Links saved from a local development catalog only work on the same host and port.
- Confirm that you already applied before recording a tracker entry. Duplicate checks still run. Changing the title, employer or URL clears the confirmation.
- Posted pay and interview estimates stay in the preview. Verify pay period and currency before entering any amounts.
- **Clear draft** returns to the ordinary form. Closing the page discards the preview. Keep the file private if you want to review it later.

The reader accepts up to three roles and 32 KiB in `jobber.shortlist` version 1. It does not visit the links, scrape pages, send applications or write a record on import.

## Docker on a local machine

With Docker Compose and a local `.env` file, run `docker compose up --build` from `app`. For a new installation, copy `.env.example` to `.env` if this file does not exist yet. Open http://127.0.0.1:44455. The server applies migrations to the database in the mounted data directory. Startup never imports sample applications. If you already have a database, make a backup first.

## Keep a recovery copy

The image runs compiled code, checks `/api/health` and includes the migration
SQL and snapshot command. Compose runs it as root, as earlier versions did, so
an existing data folder stays writable. To run without root on Linux, give your
account ownership of the data folder, its database and any journal files, then
set `TRACKER_UID` and `TRACKER_GID` to that account's IDs. Without Compose, the
image runs as user 1000.

## Full SQLite snapshot

Use Node 24 and an existing private directory **outside the checkout**. The
example paths are relative to `app`. Choose a new destination each time.

```sh
npm run snapshot -- create data/jobsearch.db ../../../private/first.db
npm run snapshot -- verify ../../../private/first.db
```

The command accepts explicit local files from Applybase or JobStuff. It ignores
`DATABASE_PATH` and never starts a server. SQLite includes committed changes
still in the write-ahead log. A busy database can delay the copy, so pause
writers before migrating. The command checks integrity and foreign keys and
reports only application and event counts. A verified copy appears at a new
filename using a hard link on the destination disk. Choose a local filesystem
supporting hard links. An existing destination or matching journal stops the
command. No original file is replaced.

Keep snapshots private. They include every stored table and field, including
notes, pay and settings, in plain SQLite. External files such as a résumé,
documents and environment configuration need their own backups. Keep the
matching app version and lockfile. Verify the snapshot, then make another
working copy in an empty directory and try the matching app against that copy.
Keep the original database and backup untouched. Opening a copy with a newer
app may migrate it.

## Optional local application transfer

The `transfer` command runs directly against SQLite. It takes explicit paths, ignores `DATABASE_PATH`, and needs no running server, network, file upload or account. Use a private local directory for the JSON. It contains readable employer names and posting URLs. The existing CSV endpoint remains a report limited to 5,000 rows and omits reminders and history.

### Move an application list from JobStuff

Use a consistent, private copy of the JobStuff SQLite database as the **export source**. The selected application and stage-history columns are shared, so this step does not need Applybase migrations in the source. Run the commands below from Applybase. Substitute paths to the actual copies, and preview against a separate, migrated Applybase destination. Do not point the Applybase server or migration command at a JobStuff database. Stop if validation reports incompatible fields.

```sh
npm run transfer -- export data/jobstuff-copy.db data/from-jobstuff.applybase.json
npm run transfer -- preview data/review.db data/from-jobstuff.applybase.json
```

A stored reminder date keeps the same calendar date. JobStuff displays the queue in UTC and Applybase uses your browser’s calendar, so the time a reminder first appears can differ. The transfer intentionally excludes free-text notes, compensation, attachments and settings. Retain the original backups.

### Export a new file

```sh
npm run transfer -- export data/jobsearch.db data/applications.applybase.json
```

Choose an existing private parent directory. The command refuses to replace a file. Unchanged tracking data produces the same bytes. All applications, including archived ones, are included in ID order. Format `applybase.applications`, version `1`, stores a JSON array named `applications` with these fields.

- Title, employer, posting URL, location, remote flag, source and status
- Application, creation and update timestamps, follow-up date and completion flag
- Per-application stage history with stage, outcome, actor and timestamp

This is a selective transfer. Settings, tracker links and clicks, IDs, duplicate keys, attachments, resume labels, compensation, descriptions and notes stay out. The tool rejects non-HTTP(S) posting URLs, embedded user information and common signed-link parameters. Review links for other private content before moving the file. Keep a full database backup separately.

### Preview against the destination

Use an existing migrated destination. For a separate empty database, set `DATABASE_PATH` to a **new** local path in a separate shell, run `npm run db:migrate`, then close that shell. These examples use `data/review.db`.

```sh
npm run transfer -- preview data/review.db data/applications.applybase.json
```

Preview reads the destination without adding or modifying records. Check application and event counts, the status breakdown and the reminder groups. The review uses the computer’s local day. Inactive applications and completed reminders are counted separately. The JSON input limit is 32 MiB. Unsupported versions, unexpected fields, invalid dates or malformed rows stop the transfer. Validation paths use zero-based array indexes.

The command checks normalized posting URLs and normalized title plus employer, both within the file and against every destination row, including archived applications. Either match blocks the entire batch, even for intentional reapplications. The report counts matching rules and shows the first 25 conflicts with one-based row numbers. A single row can match both rules. If needed, make a separate copy containing only genuinely new entries and preview it again. Never discard the original.

### Add only after review

If `canImport` is true, copy the full `confirmation` value into the command below in place of `PREVIEW_CODE`. Skip this step to leave the destination unchanged.

```sh
npm run transfer -- import data/review.db data/applications.applybase.json --confirm PREVIEW_CODE
```

The confirmation binds the reviewed bytes to the resolved destination path. It guards against accidental changes. Anyone with local file access can generate a new code. Editing the file or switching targets requires another preview. Import validates again, checks duplicates under the SQLite write lock, assigns new IDs, rebuilds matching keys and inserts history in one transaction. A failure rolls back the batch. No rows are overwritten, merged or deleted. Refresh any open app after a successful import.

Exit code 0 means success. A blocked or empty preview exits 2 without a confirmation code. Other errors exit 1. For a locked database, close other writers and preview again. If the result is uncertain after interruption, preview again before retrying. A committed batch will now match existing rows. Use `npm run transfer -- --help` for syntax.
