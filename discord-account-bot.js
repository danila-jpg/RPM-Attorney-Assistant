import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown, MessageFlags, PermissionFlagsBits } from "discord.js";
import { transaction } from "./news-store.js";
import { noMentions, snowflake } from "./news-content.js";
import { accountSnapshot, accountUrl, invite, notificationTitles, roleKeys, roleNames, remainingTime,
  scheduleDiscordReminders } from "./discord-account-store.js";

export const accountCommands = {
  profile:"Связанный аккаунт RPM",subscription:"Состояние подписки",remaining:"Время до окончания подписки",
  awards:"Награды RPM",link:"Подключить Discord к RPM",support:"Техническая поддержка",renew:"Продлить подписку",help:"Команды RPM"
};
const defaultBodies = {
  linked:"Ваш аккаунт RPM Attorney Assistant успешно связан с Discord.\n\nТеперь вы можете входить в помощник через Discord и получать уведомления о состоянии подписки.",
  unlinked:"Связь Discord с аккаунтом RPM Attorney Assistant удалена.",
  activated:"Доступ по подписке RPM активирован.",payment:"Оплата подписки RPM подтверждена.",
  renewed:"Срок подписки RPM обновлён.",reminder:"Откройте личный кабинет, чтобы продлить доступ.",
  expired:"Для восстановления доступа откройте личный кабинет и оформите продление.",
  award:"Откройте раздел «Награды» в личном кабинете.",support:"В разделе «Поддержка» появился ответ на ваше обращение.",
  device:"В аккаунт RPM выполнен вход с нового устройства. Если это были не вы, откройте настройки безопасности.",
  test:"Личные сообщения от RPM Attorney Assistant работают."
};
const destination = { support:"#supportSection",award:"#releaseRewards",device:"#passwordForm",linked:"#linkedAccounts",unlinked:"#linkedAccounts" };
const dangerousPermissions = [
  PermissionFlagsBits.Administrator,PermissionFlagsBits.ManageGuild,PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,PermissionFlagsBits.ManageMessages,PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.KickMembers,PermissionFlagsBits.BanMembers,PermissionFlagsBits.ModerateMembers,
  PermissionFlagsBits.ManageNicknames,PermissionFlagsBits.ViewAuditLog,PermissionFlagsBits.ManageEvents,
  PermissionFlagsBits.ManageThreads,PermissionFlagsBits.MentionEveryone
];
const errorCode = error => String(error.code || error.name || "Error").replace(/[^\w-]/gu,"").slice(0,50);
const log = (db,action,result) => db.query("INSERT INTO rpm_discord_account_log(action,result) VALUES($1,$2)",[action,result]);
const buttons = (url,label = "Личный кабинет") => [new ActionRowBuilder().addComponents(
  new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url))];

export function managedRoles(config,env) {
  const resolved = Object.fromEntries(roleKeys.map(key => [key, config.roles?.[key] ||
    env["DISCORD_" + key.toUpperCase() + "_ROLE_ID"]]));
  const values = Object.values(resolved).filter(snowflake);
  if (new Set(values).size !== values.length) throw Object.assign(new Error("Duplicate configured role IDs"),{code:"ROLE_MAPPING"});
  return resolved;
}

export async function syncMemberRoles(db,guild,discordId,snapshot,mapping) {
  let member;
  try { member = await guild.members.fetch({ user:discordId,force:true }); }
  catch (error) {
    if (Number(error.code) !== 10007) throw error;
    await db.query("DELETE FROM rpm_discord_role_grants WHERE discord_id=$1 AND guild_id=$2",[discordId,guild.id]);
    return false;
  }
  const desired = new Map(Object.entries(mapping).filter(([key,id]) => snapshot?.usable && snowflake(id) &&
    (key === "verified" || (key === "customer" ? snapshot.active : snapshot[key]))).map(([key,id]) => [id,roleNames[key]]));
  const { rows } = await db.query("SELECT role_id FROM rpm_discord_role_grants WHERE discord_id=$1 AND guild_id=$2",[discordId,guild.id]);
  const granted = new Set(rows.map(row => row.role_id));
  for (const id of granted) {
    if (desired.has(id)) continue;
    if (member.roles.cache.has(id)) await member.roles.remove(id,"RPM account role reconciliation");
    await db.query("DELETE FROM rpm_discord_role_grants WHERE discord_id=$1 AND guild_id=$2 AND role_id=$3",[discordId,guild.id,id]);
  }
  for (const [id,label] of desired) {
    if (member.roles.cache.has(id)) continue;
    const role = await guild.roles.fetch(id);
    if (!role?.editable || role.managed || role.id === guild.id || role.permissions.any(dangerousPermissions,false)) {
      throw Object.assign(new Error("Role outside the bot's managed hierarchy"),{ code:"ROLE_PERMISSIONS" });
    }
    // Record intent first so discovery can repeat the idempotent Discord operation.
    await db.query(`INSERT INTO rpm_discord_role_grants(discord_id,guild_id,role_id,label)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[discordId,guild.id,id,label]);
    await member.roles.add(id,"RPM account role reconciliation");
  }
  return true;
}

export async function deliverDiscordDm(pool,client,templates) {
  const { rows:[job] } = await pool.query(`UPDATE rpm_discord_dm_jobs SET status='sending',claimed_at=now(),attempts=attempts+1
    WHERE id=(SELECT id FROM rpm_discord_dm_jobs WHERE status='pending' AND due_at<=now() AND expires_at>now()
      ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`);
  if (!job) return false;
  await transaction(pool,async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1),1)",[job.discord_id]);
    await db.query("SELECT id FROM rpm_discord_accounts WHERE id=$1 FOR UPDATE",[job.link_id]);
    const account = await accountSnapshot(db,null,job.discord_id);
    const activeLink = account?.id === job.link_id && account.usable && account.dm_enabled;
    const allowed = job.kind === "unlinked" ? !account : activeLink &&
      (job.kind === "test" || (account.dm_status !== "blocked" && account.categories.includes(job.category))) &&
      (!job.subscription_end || Number(new Date(job.subscription_end)) === Number(new Date(account.expires_at))) &&
      (job.kind !== "reminder" || new Date(account.dm_since) <= new Date(job.due_at));
    let status = "cancelled";
    let error = null;
    if (allowed && +new Date(job.expires_at)>Date.now()) {
      const ending = account?.expires_at;
      const embed = { title:notificationTitles[job.kind],description:templates[job.kind] || defaultBodies[job.kind],
        color:0x71368a,footer:{text:"RPM Attorney Assistant"} };
      if (job.category === "subscription") embed.fields = [
        { name:"Окончание подписки",value:ending ? "<t:" + Math.floor(+new Date(ending)/1000) + ":F>" : "Дата недоступна",inline:true },
        { name:"Осталось",value:remainingTime(ending),inline:true }
      ];
      try {
        const user = await client.users.fetch(job.discord_id);
        const dm = await user.createDM();
        await dm.send({ embeds:[embed],components:buttons(accountUrl + (destination[job.kind] || "")),
          allowedMentions:noMentions,nonce:job.id.replaceAll("-","").slice(0,25),enforceNonce:true });
        status = "sent";
      } catch (failure) {
        status = "failed";
        error = errorCode(failure);
      }
      if (activeLink) await db.query("UPDATE rpm_discord_accounts SET dm_status=$2 WHERE id=$1",
        [job.link_id,error ? (error === "50007" ? "blocked" : "failed") : "sent"]);
      if (error === "50007") await db.query(`UPDATE rpm_discord_dm_jobs SET status='cancelled',finished_at=now(),error_code='50007'
        WHERE link_id=$1 AND status='pending'`,[job.link_id]);
    }
    await db.query("UPDATE rpm_discord_dm_jobs SET status=$2,finished_at=now(),error_code=$3 WHERE id=$1",[job.id,status,error]);
    await log(db,"dm:" + job.kind,error || status);
  });
  return true;
}

export function createDiscordAccountBot(pool,env = process.env) {
  const enabled = env.DISCORD_OAUTH_ENABLED === "true";
  const dm = env.DISCORD_DM_NOTIFICATIONS_ENABLED === "true";
  const roles = env.DISCORD_ROLE_SYNC_ENABLED === "true";
  const guildId = env.DISCORD_GUILD_ID;
  let running = false;

  async function register(client) {
    if (!enabled) return;
    const guild = await client.guilds.fetch(guildId);
    const existing = await guild.commands.fetch();
    for (const [name,description] of Object.entries(accountCommands)) {
      const command = existing.find(item => item.name === name);
      if (!command) await guild.commands.create({ name,description });
      else if (command.description !== description) await command.edit({ description });
    }
  }

  async function command(interaction) {
    if (!enabled || !interaction.isChatInputCommand() || interaction.guildId !== guildId ||
      !Object.hasOwn(accountCommands,interaction.commandName)) return;
    await interaction.deferReply({ flags:MessageFlags.Ephemeral });
    const name = interaction.commandName;
    let content, url = accountUrl;
    try {
      if (name === "help") content = Object.entries(accountCommands).map(([key,label]) => "/" + key + " · " + label).join("\n");
      else if (name === "link") {
        content = "Войдите в RPM и откройте «Связанные аккаунты».";
        url += "#linkedAccounts";
      } else if (name === "renew" || name === "support") {
        content = name === "renew" ? "Оформите продление в личном кабинете." : "Откройте техническую поддержку.";
        url += name === "renew" ? "#renewalSection" : "#supportSection";
      } else {
        const account = await accountSnapshot(pool,null,interaction.user.id);
        if (!account?.usable) content = "Подключите Discord к действующему аккаунту RPM через личный кабинет.";
        else if (name === "awards") content = account.beta_tester ? "**Beta Tester — Founding Member**" : "Наград пока нет.";
        else {
          const end = account.expires_at ? "<t:" + Math.floor(+new Date(account.expires_at)/1000) + ":F>" : "—";
          const access = account.active ? "Подписка активна" : "Активной подписки нет";
          content = (name === "profile" ? "**Аккаунт RPM · " + escapeMarkdown(account.rpm_username) + "**\n" : "") + access +
            "\nОкончание · " + end + "\nОсталось · " + remainingTime(account.expires_at);
        }
      }
    } catch (error) {
      console.warn("Discord account command:",errorCode(error));
      content = "Данные временно недоступны.";
    }
    await interaction.editReply({ content,components:buttons(url),allowedMentions:noMentions });
  }

  async function tick(client) {
    if (running || !client?.isReady() || !(dm || roles)) return;
    running = true;
    try {
      const { rows:[config] } = await pool.query("SELECT * FROM rpm_discord_account_config WHERE singleton");
      if (dm) {
        // A crash after a send is ambiguous. Preserve at-most-once delivery instead of replaying it.
        await pool.query(`UPDATE rpm_discord_dm_jobs SET status='failed',finished_at=now(),error_code='DELIVERY_UNKNOWN'
          WHERE status='sending' AND claimed_at<now()-interval '10 minutes'`);
        await scheduleDiscordReminders(pool);
        for (let index=0; index<8; index++) {
          if (!await deliverDiscordDm(pool,client,config.templates)) break;
        }
      }
      if (roles) {
        const mapping = managedRoles(config,env);
        const guild = await client.guilds.fetch(guildId);
        const { rows } = await pool.query(`SELECT discord_id FROM (
          SELECT discord_id,roles_due_at AS due_at FROM rpm_discord_accounts
          UNION ALL SELECT discord_id,due_at FROM rpm_discord_role_cleanup
        ) due WHERE due_at<=now() GROUP BY discord_id ORDER BY min(due_at) LIMIT 12`);
        for (const { discord_id:id } of rows) await transaction(pool,async db => {
          const { rows:[lock] } = await db.query("SELECT pg_try_advisory_xact_lock(hashtext($1),1) AS acquired",[id]);
          if (!lock.acquired) return;
          const account = await accountSnapshot(db,null,id);
          try {
            const member = await syncMemberRoles(pool,guild,id,account,mapping);
            await db.query(`UPDATE rpm_discord_accounts SET is_member=$2,roles_synced_at=now(),
              roles_due_at=least(now()+interval '5 minutes',
                CASE WHEN $3::timestamptz>now() THEN $3 ELSE 'infinity'::timestamptz END) WHERE discord_id=$1`,
            [id,member,account?.expires_at ?? null]);
            await db.query("DELETE FROM rpm_discord_role_cleanup WHERE discord_id=$1",[id]);
            await log(db,"roles",member ? "synced" : "not_member");
          } catch (error) {
            await db.query("UPDATE rpm_discord_accounts SET roles_due_at=now()+interval '15 minutes' WHERE discord_id=$1",[id]);
            await db.query("UPDATE rpm_discord_role_cleanup SET due_at=now()+interval '15 minutes' WHERE discord_id=$1",[id]);
            await log(db,"roles",errorCode(error));
          }
        });
      }
    } catch (error) { console.warn("Discord account worker:",errorCode(error)); }
    finally { running = false; }
  }
  return { gateway:enabled || dm || roles, register, command, tick };
}
