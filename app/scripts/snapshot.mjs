// One-file recovery copies for trusted local Applybase or JobStuff databases.
// This command never guesses a live path or restores over an installation.
import { backup, DatabaseSync } from "node:sqlite";
import {
  chmodSync, linkSync, lstatSync, mkdtempSync, realpathSync,
  rmdirSync, rmSync, statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

class SnapshotError extends Error {}
const usage = [
  "npm run snapshot -- create <source.db> <new-copy.db>",
  "npm run snapshot -- verify <copy.db>",
].join("\n");

function local(path) {
  if (!path || /^(?:[\\/]{2}|[a-z][a-z0-9+.-]*:\/\/|file:)/i.test(path)) {
    throw new SnapshotError("Choose a regular local file.");
  }
  return resolve(path);
}

function openReadOnly(path) {
  if (!statSync(path).isFile()) throw new SnapshotError("Expected a file.");
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try {
    db.exec("PRAGMA trusted_schema = OFF; PRAGMA query_only = ON");
    const count = db.prepare(
      "SELECT count(*) AS n FROM sqlite_schema WHERE type = 'table' AND name IN ('jobs', 'stage_events')",
    ).get();
    if (count.n !== 2) throw new SnapshotError("Expected an application tracker database.");
    db.prepare("SELECT id, title, employer, job_url, status FROM jobs LIMIT 0");
    db.prepare("SELECT id, job_id, stage FROM stage_events LIMIT 0");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function verify(path) {
  const db = openReadOnly(path);
  try {
    // Keep all checks and counts on the same consistent read transaction.
    db.exec("BEGIN");
    const row = db.prepare("PRAGMA integrity_check(1)").get();
    if (row?.integrity_check !== "ok") throw new SnapshotError("SQLite integrity check failed.");
    if (db.prepare("PRAGMA foreign_key_check").get()) {
      throw new SnapshotError("A foreign key points to a missing record.");
    }
    const jobs = db.prepare("SELECT count(*) AS n FROM jobs").get().n;
    const events = db.prepare("SELECT count(*) AS n FROM stage_events").get().n;
    return { jobs, events };
  } finally {
    db.close();
  }
}

const suffixes = ["", "-wal", "-shm", "-journal"];

function requireUnused(path) {
  // An old journal could be replayed against the new database.
  for (const suffix of suffixes) {
    if (lstatSync(path + suffix, { throwIfNoEntry: false })) {
      throw new SnapshotError("Choose an unused destination without database or journal files.");
    }
  }
}

async function create(source, target) {
  requireUnused(target);
  const folder = realpathSync(dirname(target));
  const db = openReadOnly(source);
  let staging;
  try {
    staging = mkdtempSync(join(folder, ".applybase-copy-"));
    const copy = join(staging, "snapshot.db");
    // SQLite's backup API includes committed changes still in a WAL.
    await backup(db, copy);
    chmodSync(copy, 0o600);
    const counts = verify(copy);
    requireUnused(target);
    // Publish only a complete, verified copy. A racing writer cannot be replaced.
    linkSync(copy, target);
    return counts;
  } finally {
    db.close();
    if (staging) {
      for (const suffix of suffixes) {
        rmSync(join(staging, "snapshot.db" + suffix), { force: true });
      }
      rmdirSync(staging);
    }
  }
}

export async function snapshot(args) {
  const [command, input, output] = args;
  if (command === "verify" && args.length === 2) return verify(local(input));
  if (command === "create" && args.length === 3) return create(local(input), local(output));
  throw new SnapshotError(usage);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { jobs, events } = await snapshot(process.argv.slice(2));
    const applications = jobs === 1 ? "application" : "applications";
    const stages = events === 1 ? "stage event" : "stage events";
    console.log(`Verified ${jobs} ${applications} and ${events} ${stages} in the SQLite snapshot.`);
  } catch (error) {
    const message = error instanceof SnapshotError
      ? error.message
      : "Check the database, permissions and destination filesystem. A local disk with hard links is required.";
    console.error(message);
    process.exitCode = 1;
  }
}
