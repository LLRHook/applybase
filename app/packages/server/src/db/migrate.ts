import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { isNull, or, eq } from "drizzle-orm";
import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import { mkdirSync, existsSync } from "fs";

import { normalizeJobUrl, buildJobNormalizedKey } from "@jobsearch/shared";
import * as schema from "./schema.js";

export async function backfillCanonicalFields(client: Client): Promise<number> {
  const db = drizzle(client, { schema });
  const { jobs } = schema;
  let total = 0;
  // Bound memory and allow an interrupted migration to resume.
  while (true) {
    const count = await db.transaction(async (tx) => {
      const rows = await tx
        .select({ id: jobs.id, jobUrl: jobs.jobUrl, employer: jobs.employer, title: jobs.title })
        .from(jobs)
        .where(or(isNull(jobs.canonicalUrl), isNull(jobs.normalizedKey)))
        .limit(250);
      for (const row of rows) {
        await tx.update(jobs).set({
          canonicalUrl: normalizeJobUrl(row.jobUrl),
          normalizedKey: buildJobNormalizedKey(row.employer, row.title),
        }).where(eq(jobs.id, row.id));
      }
      return rows.length;
    });
    total += count;
    if (count < 250) return total;
  }
}

export async function runMigrations(client: Client): Promise<{ backfilled: number }> {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const db = drizzle(client);
  const migrationsFolder = resolve(__dirname, "../../drizzle");
  await migrate(db, { migrationsFolder });
  const backfilled = await backfillCanonicalFields(client);
  return { backfilled };
}

async function main() {
  const { getConfig } = await import("../lib/config.js");
  const dbPath = getConfig().databasePath;

  const dir = dirname(resolve(dbPath));
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  const client = createClient({ url: `file:${resolve(dbPath)}` });
  try {
    const { backfilled } = await runMigrations(client);
    console.log(`Migrations complete. Updated ${backfilled} job keys.`);
  } finally {
    client.close();
  }
}

const isEntrypoint =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
