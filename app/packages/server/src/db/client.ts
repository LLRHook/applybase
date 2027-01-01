import { resolve } from "path";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "./schema.js";

let db: ReturnType<typeof createDbFromClient> | null = null;

export async function configureSqlitePragmas(client: Client, isMemory = false): Promise<void> {
  await client.execute("PRAGMA foreign_keys = ON");
  if (!isMemory) {
    await client.execute("PRAGMA journal_mode = WAL");
  }
}

export function createDbFromClient(client: Client) {
  return drizzle(client, { schema });
}

async function createDb() {
  const { getConfig } = await import("../lib/config.js");
  const config = getConfig();
  const absPath = resolve(config.databasePath);
  const client = createClient({
    url: `file:${absPath}`,
  });
  await configureSqlitePragmas(client);
  return createDbFromClient(client);
}

export async function getDb() {
  if (!db) {
    db = await createDb();
  }
  return db;
}

export type DrizzleDB = ReturnType<typeof createDbFromClient>;
