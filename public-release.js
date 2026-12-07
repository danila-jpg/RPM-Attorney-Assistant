export const defaultDiscord = "https://discord.gg/GHCx6uRtM";

const services = {
  web: "Веб-приложение",
  database: "PostgreSQL",
  gemini: "Gemini",
  laws: "Нормативная база",
  auth: "Авторизация",
  support: "Техническая поддержка"
};
const defaults = { discordUrl: defaultDiscord, maintenanceService: "", maintenanceUntil: null };
const aiState = { ready: "operational", fallback: "degraded", unstable: "degraded", offline: "offline" };

export function normalizeDiscordInvite(value) {
  if (typeof value !== "string") return null;
  const match = /^https:\/\/(?:discord\.gg\/|discord\.com\/invite\/)([A-Za-z0-9-]{2,64})\/?$/u.exec(value.trim());
  return match ? "https://discord.gg/" + match[1] : null;
}

export function registerReleaseRoutes(app, { pool, requireOwner, checkGemini, checkLaws }) {
  async function settings() {
    const { rows } = await pool.query({
      text: `SELECT discord_url AS "discordUrl", maintenance_service AS "maintenanceService",
        maintenance_until AS "maintenanceUntil" FROM rpm_public_release_settings WHERE id`,
      query_timeout: 2500
    });
    const current = rows[0] || defaults;
    return { ...current, discordUrl: normalizeDiscordInvite(current.discordUrl) || defaultDiscord };
  }

  app.get("/api/public/community", async (_req, res) => {
    const current = await settings().catch(() => defaults);
    res.json({ discordUrl: current.discordUrl });
  });

  app.get("/api/owner/public-release", requireOwner, async (req, res) => {
    if (!req.adminSessionVerified) return res.sendStatus(403);
    res.json(await settings());
  });
  app.put("/api/owner/public-release", requireOwner, async (req, res) => {
    if (!req.adminSessionVerified) return res.sendStatus(403);
    const { maintenanceService, maintenanceUntil } = req.body || {};
    const discordUrl = normalizeDiscordInvite(req.body?.discordUrl);
    const validService = ["", "all"].includes(maintenanceService) || Object.hasOwn(services, maintenanceService);
    const until = maintenanceService && typeof maintenanceUntil === "string" ? new Date(maintenanceUntil) : null;
    if (!discordUrl || !validService || (maintenanceService && !(until?.getTime() > Date.now()))) {
      return res.status(400).json({ error: "Укажите приглашение Discord и время окончания технических работ." });
    }
    await pool.query(`
      INSERT INTO rpm_public_release_settings (id, discord_url, maintenance_service, maintenance_until)
      VALUES (true, $1, $2, $3)
      ON CONFLICT (id) DO UPDATE SET discord_url=EXCLUDED.discord_url,
        maintenance_service=EXCLUDED.maintenance_service, maintenance_until=EXCLUDED.maintenance_until
    `, [discordUrl, maintenanceService, until]);
    res.json({ discordUrl, maintenanceService, maintenanceUntil: until });
  });

  let pending;
  let lastCheck;
  const query = text => pool.query({ text, query_timeout: 2500 });
  async function check() {
    const checks = await Promise.allSettled([
      query("SELECT 1"),
      checkGemini(),
      checkLaws(),
      query("SELECT 1 FROM rpm_users CROSS JOIN rpm_devices CROSS JOIN rpm_sessions LIMIT 0"),
      query("SELECT 1 FROM rpm_support_tickets CROSS JOIN rpm_support_messages LIMIT 0")
    ]);
    const [database, gemini, laws, auth, support] = checks.map((result, index) => {
      if (index === 1) return aiState[result.value?.state] || "unknown";
      return result.status === "fulfilled" && result.value !== false ? "operational" : "offline";
    });
    return { states: { web: "operational", database, gemini, laws, auth, support }, checkedAt: new Date().toISOString() };
  }

  app.get("/api/public/status", async (_req, res) => {
    if (!lastCheck || Date.now() - Date.parse(lastCheck.checkedAt) > 30000) {
      pending ||= check().then(result => { lastCheck = result; }).finally(() => { pending = null; });
      await pending;
    }
    const current = await settings().catch(() => defaults);
    const maintenance = Date.parse(current.maintenanceUntil) > Date.now() ? current.maintenanceService : "";
    res.json({
      checkedAt: lastCheck.checkedAt,
      services: Object.entries(services).map(([id, name]) => ({
        id, name, state: maintenance === "all" || maintenance === id ? "maintenance" : lastCheck.states[id],
        ...(maintenance === "all" || maintenance === id ? { maintenanceUntil: current.maintenanceUntil } : {})
      }))
    });
  });
}
