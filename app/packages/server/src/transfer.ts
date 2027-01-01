import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { createDbFromClient } from "./db/client.js";
import { exportBackup, importBackup, previewBackup, TransferError } from "./services/transfer.service.js";

const usage = `Run from app/ with explicit local paths:
  npm run transfer -- export <database> <new.json>
  npm run transfer -- preview <database> <file.json>
  npm run transfer -- import <database> <file.json> --confirm <preview-code>`;
const maxBytes = 32 * 1024 * 1024;

function checkSize(bytes: number) {
  if (bytes > maxBytes) throw new TransferError("Backup exceeds the 32 MiB transfer limit.");
}

function localPath(path: string) {
  if (!path || /^[\\/]{2}|^[a-z]+:\/\//i.test(path)) {
    throw new TransferError("Use a local filesystem path.");
  }
  return resolve(path);
}

function readBackup(path: string) {
  const info = statSync(path);
  if (!info.isFile()) throw new TransferError("Expected a JSON file.");
  checkSize(info.size);
  const bytes = readFileSync(path);
  checkSize(bytes.length);
  try {
    return { bytes, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    throw new TransferError("Expected valid UTF-8 JSON.");
  }
}

export async function transfer(args: string[]) {
  const [command, database, json, flag, confirmation] = args;
  if (!["export", "preview", "import"].includes(command) ||
      (command === "import" ? args.length !== 5 || flag !== "--confirm" : args.length !== 3)) {
    throw new TransferError(usage);
  }

  // No implicit database, .env, migration, HTTP listener or remote libSQL URL.
  const dbPath = realpathSync(localPath(database));
  if (!statSync(dbPath).isFile() || /[?#%]/.test(dbPath)) {
    throw new TransferError("Expected an existing SQLite file without ?, # or % in its path.");
  }
  const file = localPath(json);
  if (!file.toLowerCase().endsWith(".json")) throw new TransferError("Use a .json transfer file.");

  const client = createClient({ url: `file:${dbPath}` });
  try {
    if (command !== "import") await client.execute("PRAGMA query_only = ON");
    // The JobStuff source schema has the same selected application and
    // history columns, but no Applybase duplicate keys. Never migrate it.
    const db = createDbFromClient(client);
    if (command === "export") {
      const backup = await exportBackup(db);
      const data = JSON.stringify(backup, null, 2) + "\n";
      checkSize(Buffer.byteLength(data));
      writeFileSync(file, data, { flag: "wx", mode: 0o600 });
      return { exported: backup.applications.length, version: backup.version };
    }

    // Detect a pre-migration target during review, before offering confirmation.
    await client.execute("SELECT canonical_url, normalized_key FROM jobs LIMIT 0");
    const { bytes, value } = readBackup(file);
    const code = createHash("sha256").update(dbPath).update("\0").update(bytes).digest("hex");
    if (command === "preview") {
      const report = await previewBackup(db, value);
      return {
        ...report,
        conflictCount: report.conflicts.length,
        conflicts: report.conflicts.slice(0, 25),
        confirmation: report.canImport ? code : undefined,
      };
    }
    if (confirmation !== code) {
      throw new TransferError("Confirmation mismatch. Preview this file against this database again.");
    }
    return await importBackup(db, value);
  } finally {
    client.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
  } else {
    transfer(args).then((result) => {
      console.log(JSON.stringify(result, null, 2));
      if ("canImport" in result && !result.canImport) process.exitCode = 2;
    }).catch((error) => {
      // Driver exceptions can include SQL parameters. Keep them out of logs.
      const messages: Record<string, string> = {
        EEXIST: "Output already exists. Choose a new filename.",
        ENOENT: "Missing path. Check the database, input file and output directory.",
        EACCES: "Access denied. Check local file permissions.",
      };
      console.error(error instanceof TransferError ? error.message :
        messages[error.code] ?? "Transfer failed. Check the paths, migrations, database lock and disk space.");
      process.exitCode = 1;
    });
  }
}
