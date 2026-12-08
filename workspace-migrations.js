import { readFile } from "node:fs/promises";
import { seedLegislativeCatalog } from "./legislative-catalog.js";

const migrations = ["002_workspace.sql", "003_appearance.sql", "004_workspace_personal.sql", "005_subscription_plans.sql", "006_calendar_details.sql", "007_crm_clients.sql", "008_live_assistant.sql", "009_help_center.sql", "010_ank_announcement.sql", "011_request_limits.sql", "012_legal_crm.sql", "013_workspace_announcement_management.sql", "014_government_links.sql", "015_lecture_studio.sql", "016_government_editions.sql", "017_government_link_catalog.sql", "018_government_training_results.sql", "019_roleplay_library.sql", "020_legislative_sources.sql", "021_legislative_workspace.sql", "022_rich_announcements.sql", "023_support_retention.sql", "024_guest_support.sql"];
migrations.push("025_gemini_settings.sql", "026_public_release.sql", "027_release_celebration.sql", "028_release_announcement_link.sql", "029_prepare_official_release_event.sql", "030_discord_news.sql");
const migrationLock = 59047;
migrations.push("031_news_embed_format.sql", "032_discord_accounts.sql");

export async function migrateWorkspace(pool) {
  const db = await pool.connect();
  let failed = true;
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock($1)", [migrationLock]);
    for (const file of migrations) {
      const sql = await readFile(new URL("./migrations/" + file, import.meta.url), "utf8");
      // The SQL files also support standalone execution in the SQL editor.
      const body = sql.trim().match(/^BEGIN;\s*([\s\S]+)\s*COMMIT;$/);
      if (!body) throw new Error("Invalid migration transaction: " + file);
      await db.query(body[1]);
    }
    const laws = JSON.parse(await readFile(new URL("./laws.json", import.meta.url), "utf8"));
    await seedLegislativeCatalog(db, [...(laws.documents || []), ...(laws.archivedDocuments || [])].filter(doc => doc && doc.status !== "draft"));
    await db.query("COMMIT");
    failed = false;
  } finally {
    // Closing a failed connection rolls back its transaction.
    db.release(failed);
  }
}
