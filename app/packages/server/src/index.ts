import "dotenv/config";
import { getConfig } from "./lib/config.js";
import { getDb } from "./db/client.js";
import { createApp } from "./app.js";

const config = getConfig();
const db = await getDb();
// Containers already migrate on startup. Reuse the configured database and
// wait for migrations before opening the HTTP port. Local startup stays opt-in.
if (process.argv[2] === "--migrate") {
  const { runMigrations } = await import("./db/migrate.js");
  try {
    const { backfilled } = await runMigrations(db.$client);
    console.log(`Migrations complete. Updated ${backfilled} job keys.`);
  } catch (error) {
    db.$client.close();
    throw error;
  }
}

const app = createApp(db);

app.listen(config.port, () => {
  console.log(`Server running on http://localhost:${config.port}`);
  console.log(`Environment: ${config.nodeEnv}`);
});
