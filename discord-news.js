import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { ChannelType, Client, Events, GatewayIntentBits, MessageFlags, MessageType, Partials, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { categories, legacyNewsMarker, newsEmbeds, newsToken, noMentions, publicImage, siteUpdates, snowflake, validateNews } from "./news-content.js";
import { withHistoricalCopy } from "./news-history.js";
import { enqueueNews, newsOperation, transaction } from "./news-store.js";

const channelTypes = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const settings = async db => (await db.query("SELECT enabled,editors FROM rpm_discord_settings WHERE singleton")).rows[0];
const failureCode = error => String(error.code || error.name || "Error").replace(/[^\w-]/gu, "").slice(0, 60);
const report = error => console.warn("Discord news:", failureCode(error));
const missingMessage = error => Number(error.code) === 10008;
const validType = message => message.type === MessageType.Default || message.type === MessageType.Reply;

export async function* channelHistory(channel, since = 0) {
  let before;
  for (;;) {
    const page = await channel.messages.fetch({ limit: 100, before, cache: false });
    if (!page.size) return;
    const batch = [...page.values()].sort((a,b) => b.createdTimestamp - a.createdTimestamp ||
      (BigInt(b.id) > BigInt(a.id) ? 1 : -1));
    for (const message of batch) {
      if (message.createdTimestamp < since) return;
      yield message;
    }
    if (batch.length < 100) return;
    before = batch.at(-1).id;
  }
}

export function acceptsMessage(message, guildId, channelId, owner, editors) {
  return message.guildId === guildId && message.channelId === channelId &&
    validType(message) && !message.webhookId && message.author && !message.author.bot &&
    [owner, ...editors].includes(message.author.id);
}

function asNews(message) {
  const body = message.content || "";
  const firstLine = body.split("\n").find(line => line.trim())?.replace(/^\s*#+\s*/u, "").trim();
  const version = firstLine?.match(/\bv?(\d+\.\d+\.\d+(?:-[\w.-]+)?)\b/iu)?.[1];
  const images = [...message.attachments.values()]
    .filter(attachment => attachment.contentType?.startsWith("image/") && publicImage(attachment.url))
    .map(attachment => attachment.url);
  return validateNews({
    title: [...(firstLine || "Новость из Discord")].slice(0, 120).join(""),
    body: body.trim() ? body : images.length ? "Изображения к новости." : "",
    version, category: "update", images
  });
}

export async function persistDiscordMessage(pool,full) {
  const news = asNews(full);
  const { guildId,channelId } = full;
  const edited = new Date(full.editedTimestamp || full.createdTimestamp);
  await transaction(pool, async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [full.id]);
    const { rows:[old] } = await db.query("SELECT * FROM rpm_news WHERE origin_key=$1 FOR UPDATE", ["message:" + full.id]);
    if (old && (old.state === "archived" || old.edited_at >= edited)) return;
    if (!news && !old) return;
    if (!old) {
      const { rows:[matched] } = await db.query(`SELECT id FROM rpm_news WHERE guild_id=$1 AND channel_id=$2
        AND source_message_id=$3`,[guildId,channelId,full.id]);
      if (matched) return;
    }
    const id = old?.id || randomUUID();
    if (!news) {
      await db.query("UPDATE rpm_news SET state='archived',edited_at=$2,updated_at=now(),revision=revision+1 WHERE id=$1",[id,edited]);
    } else {
      await db.query(`INSERT INTO rpm_news(id,title,body,category,version,images,origin,state,on_site,
        guild_id,channel_id,source_message_id,origin_key,editor_id,published_at,edited_at)
        VALUES($1,$2,$3,$4,$5,$6,'discord','published',true,$7,$8,$9,$10,$11,$12,$13)
        ON CONFLICT(origin_key) DO UPDATE SET title=$2,body=$3,category=$4,version=$5,images=$6,
        edited_at=$13,updated_at=clock_timestamp(),revision=rpm_news.revision+1`,
      [id,news.title,news.body,news.category,news.version,news.images,guildId,channelId,full.id,
        "message:" + full.id,full.author.id,full.createdAt,edited]);
    }
    await newsOperation(db,id,news ? "discord_import" : "discord_empty",full.author.id);
  });
}

export async function archiveDiscordMessage(pool,message) {
  const { guildId,channelId } = message;
  await transaction(pool, async db => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",[message.id]);
    const { rows } = await db.query(`UPDATE rpm_news SET state='archived',updated_at=clock_timestamp(),revision=revision+1
      WHERE source_message_id=$1 AND guild_id=$2 AND channel_id=$3 AND origin='discord'
        AND state<>'archived' RETURNING id`,[message.id,guildId,channelId]);
    for (const row of rows) await newsOperation(db,row.id,"discord_deleted");
    const mapped = await db.query(`SELECT n.id FROM rpm_news n JOIN rpm_news_discord_parts p ON p.news_id=n.id
      WHERE p.message_id=$1 AND p.guild_id=$2 AND p.channel_id=$3 AND n.state='published' FOR UPDATE OF n`,
    [message.id,guildId,channelId]);
    for (const { id } of mapped.rows) {
      const { rowCount } = await db.query("DELETE FROM rpm_news_discord_parts WHERE news_id=$1 AND message_id=$2", [id,message.id]);
      if (!rowCount) continue;
      await db.query("UPDATE rpm_news SET state='archived',updated_at=clock_timestamp(),revision=revision+1 WHERE id=$1",[id]);
      await enqueueNews(db,id);
      await newsOperation(db,id,"discord_deleted");
    }
  });
}

function versionInMessage(message, version) {
  const [headline] = (message.content || "").split("\n");
  const headings = [headline, ...message.embeds.flatMap(embed => [embed.title, embed.footer?.text])].filter(Boolean);
  return headings.some(line => (line.match(/\bv?\d+\.\d+\.\d+(?:-[\w.-]+)?\b/giu) || [])
    .some(match => match.replace(/^v/iu, "") === version));
}

async function deleteMessage(channel, id) {
  try {
    await channel.messages.delete(id);
  } catch (error) {
    if (!missingMessage(error)) throw error;
  }
}

export async function deliverNews(db, channel, news, botId, approvedEditors) {
  const { rows } = await db.query("SELECT * FROM rpm_news_discord_parts WHERE news_id=$1 ORDER BY part", [news.id]);
  if (rows.some(row => row.guild_id !== channel.guildId || row.channel_id !== channel.id) ||
      (news.guild_id && (news.guild_id !== channel.guildId || news.channel_id !== channel.id))) {
    throw Object.assign(new Error("Channel changed"), { code: "CHANNEL_MISMATCH" });
  }
  const embeds = news.state === "published" && news.on_discord ? newsEmbeds(withHistoricalCopy(news)) : [];
  const parts = new Map(rows.map(row => [row.part, row.message_id]));
  if (news.source_message_id && news.origin === "history" && !parts.size) {
    if (!news.edit_only) return;
    const original = await channel.messages.fetch({ message:news.source_message_id,cache:false,force:true });
    if (original.author.id !== botId || original.webhookId) return;
    parts.set(0, original.id);
  }
  if (news.edit_only && embeds.some((_,index) => !parts.has(index))) {
    throw Object.assign(new Error("Cannot refresh without creating messages"), { code:"MESSAGE_REMOVED" });
  }
  const recovered = new Map();
  if (embeds.some((_,index) => !parts.has(index)) || !embeds.length) {
    const since = news.origin === "history" && !rows.length && embeds.length
      ? 0 : new Date(news.created_at).getTime() - 60000;
    let historicalMatch;
    for await (const message of channelHistory(channel, since)) {
      if (message.author.id === botId && !message.webhookId) {
        const embed = message.embeds[0];
        const prefix = legacyNewsMarker(news.id,"");
        const footer = embed?.footer?.text?.split(" · ").at(-1);
        const urlPrefix = siteUpdates + "?post=" + newsToken(news.id) + ".";
        const part = footer?.startsWith(prefix) ? footer.slice(prefix.length) :
          embed?.url?.startsWith(urlPrefix) ? embed.url.slice(urlPrefix.length).split("#",1)[0] : "";
        if (/^(?:0|[1-9]\d?)$/u.test(part)) recovered.set(Number(part),message.id);
      }
      if (!historicalMatch && news.origin === "history" && !rows.length && embeds.length &&
          (message.author.id === botId || acceptsMessage(message, channel.guildId, channel.id,
            approvedEditors[0], approvedEditors.slice(1))) && versionInMessage(message,news.version)) {
        const footer = message.embeds[0]?.footer?.text || "";
        if (!footer.endsWith(legacyNewsMarker(news.id,0))) historicalMatch = message;
      }
    }
    if (historicalMatch && !recovered.size) {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))",[historicalMatch.id]);
      const { rows:[matched] } = await db.query(`UPDATE rpm_news SET guild_id=$2,channel_id=$3,
        source_message_id=CASE WHEN NOT EXISTS (SELECT 1 FROM rpm_news WHERE guild_id=$2 AND channel_id=$3
          AND source_message_id=$4) THEN $4 END
        WHERE id=$1 RETURNING source_message_id`,[news.id,channel.guildId,channel.id,historicalMatch.id]);
      await newsOperation(db,news.id,"history_matched");
      if (!matched.source_message_id || historicalMatch.author.id !== botId || historicalMatch.webhookId || embeds.length !== 1) return;
      const linked = await db.query("SELECT 1 FROM rpm_news_discord_parts WHERE guild_id=$1 AND channel_id=$2 AND message_id=$3",
        [channel.guildId,channel.id,historicalMatch.id]);
      if (linked.rowCount) return;
      parts.set(0,historicalMatch.id);
    }
  }
  for (const [part,id] of recovered) if (!parts.has(part)) parts.set(part,id);
  for (const [index, embed] of embeds.entries()) {
    let id = parts.get(index);
    const payload = { embeds: [embed], allowedMentions: noMentions };
    if (id) {
      try {
        await channel.messages.edit(id, payload);
      } catch (error) {
        if (!missingMessage(error)) throw error;
        throw Object.assign(new Error("Previously published message was removed"), { code:"MESSAGE_REMOVED" });
      }
    }
    if (!id) {
      const nonce = createHash("sha256").update(legacyNewsMarker(news.id,index)).digest("hex").slice(0,25);
      id = (await channel.send({ ...payload, nonce, enforceNonce:true })).id;
    }
    await db.query(`INSERT INTO rpm_news_discord_parts(news_id,part,guild_id,channel_id,message_id)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(news_id,part) DO UPDATE SET message_id=excluded.message_id`,
    [news.id,index,channel.guildId,channel.id,id]);
  }
  for (const [part,id] of parts) {
    if (news.edit_only) break;
    if (part < embeds.length) continue;
    await deleteMessage(channel,id);
    await db.query("DELETE FROM rpm_news_discord_parts WHERE news_id=$1 AND part=$2",[news.id,part]);
  }
}

export async function runDiscordJob(pool, channel, botId, owner, canReadHistory = true) {
  return transaction(pool, async db => {
    const config = await settings(db);
    if (!config.enabled) return false;
    const { rows:[news] } = await db.query(`SELECT n.*,j.attempts,j.edit_only FROM rpm_news n JOIN rpm_news_discord_jobs j ON j.news_id=n.id
      WHERE j.status='pending' AND j.next_at<=now()
        AND (n.origin<>'history' OR j.edit_only OR n.state='archived' OR ($1 AND NOT EXISTS (
          SELECT 1 FROM rpm_news older JOIN rpm_news_discord_jobs queue ON queue.news_id=older.id
          WHERE older.origin='history' AND (older.published_at,older.version)<(n.published_at,n.version)
            AND older.state='published' AND NOT queue.edit_only AND queue.status<>'synced')))
      ORDER BY j.next_at,n.published_at,n.id LIMIT 1 FOR UPDATE OF n,j SKIP LOCKED`,[canReadHistory]);
    if (!news) return false;
    await db.query("SAVEPOINT delivery");
    try {
      await deliverNews(db,channel,news,botId,[owner,...config.editors]);
      await db.query(`UPDATE rpm_news_discord_jobs SET status='synced',synced_at=clock_timestamp(),attempted_at=clock_timestamp(),
        error_code=NULL,embed_format=1 WHERE news_id=$1`,[news.id]);
      await newsOperation(db,news.id,"discord_synced");
    } catch (error) {
      await db.query("ROLLBACK TO SAVEPOINT delivery");
      const attempts = news.attempts + 1;
      const permanent = [50001,50013,50035,10003,10008].includes(Number(error.code)) || ["CHANNEL_MISMATCH","MESSAGE_REMOVED"].includes(error.code);
      const code = failureCode(error);
      await db.query(`UPDATE rpm_news_discord_jobs SET attempts=$2,status=$3,
        next_at=clock_timestamp()+make_interval(secs=>$4),attempted_at=clock_timestamp(),error_code=$5 WHERE news_id=$1`,
      [news.id,attempts,permanent || attempts >= 8 ? "failed" : "pending",Math.min(3600,15 * 2 ** (attempts-1)),code]);
      await newsOperation(db,news.id,"discord_error:" + code);
    }
    return true;
  });
}

export function createDiscordNews(pool, env = process.env, accounts) {
  const { DISCORD_BOT_TOKEN: token, DISCORD_GUILD_ID: guildId, DISCORD_NEWS_CHANNEL_ID: channelId,
    DISCORD_OWNER_USER_ID: owner, DISCORD_TEST_CHANNEL_ID: testId } = env;
  const enabled = env.DISCORD_SYNC_ENABLED === "true";
  const configured = Boolean(token && [guildId,channelId,owner].every(snowflake));
  const wantsContent = env.DISCORD_MESSAGE_CONTENT_ENABLED === "true";
  let client, content = false, channel, running = false, stopped = false, timer, reconnect, connectionError = null;
  let reconcileAfter = "";

  async function getChannel(id) {
    if (!client?.isReady() || !snowflake(id)) throw Object.assign(new Error("Discord unavailable"), { code:"DISCORD_UNAVAILABLE" });
    const target = await client.channels.fetch(id);
    if (!target || target.guildId !== guildId || !channelTypes.includes(target.type)) {
      throw Object.assign(new Error("Unexpected channel"), { code:"CHANNEL_MISMATCH" });
    }
    const permissions = [PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.EmbedLinks];
    if (id === channelId) permissions.push(PermissionFlagsBits.ReadMessageHistory);
    if (!target.permissionsFor(client.user)?.has(permissions)) {
      throw Object.assign(new Error("Missing channel permissions"), { code:"CHANNEL_PERMISSIONS" });
    }
    return target;
  }

  async function importMessage(message, update = false) {
    if (!enabled || !content || message.guildId !== guildId || message.channelId !== channelId) return;
    const config = await settings(pool);
    if (!config.enabled) return;
    const full = message.partial || update ? await message.fetch(true) : message;
    if (!acceptsMessage(full,guildId,channelId,owner,config.editors)) return;
    return persistDiscordMessage(pool,full);
  }

  async function archiveDeleted(message) {
    if (!enabled || message.guildId !== guildId || message.channelId !== channelId || !(await settings(pool)).enabled) return;
    return archiveDiscordMessage(pool,message);
  }

  async function command(interaction) {
    if (!enabled || !configured || !interaction.isChatInputCommand() || interaction.commandName !== "news" ||
        interaction.guildId !== guildId) return;
    if (interaction.channelId !== channelId) return interaction.reply({
      content:"Команда доступна в канале новостей.",flags:MessageFlags.Ephemeral
    });
    const config = await settings(pool);
    if (!config.enabled || ![owner,...config.editors].includes(interaction.user.id) || interaction.user.bot) {
      return interaction.reply({ content:"Публикация доступна редакторам.",flags:MessageFlags.Ephemeral });
    }
    const news = validateNews({
      title:interaction.options.getString("title"),body:interaction.options.getString("text"),
      category:interaction.options.getString("category") || "update",
      version:interaction.options.getString("version") || "",
      images:[interaction.options.getString("image")].filter(Boolean)
    });
    if (!news) return interaction.reply({ content:"Проверьте текст, версию и HTTPS-ссылку на изображение.",flags:MessageFlags.Ephemeral });
    await interaction.deferReply({ flags:MessageFlags.Ephemeral });
    await transaction(pool, async db => {
      const { rows:[row] } = await db.query(`INSERT INTO rpm_news(id,title,body,category,version,images,origin,state,
        on_site,on_discord,origin_key,editor_id,published_at,guild_id,channel_id)
        VALUES($1,$2,$3,$4,$5,$6,'command','published',true,true,$7,$8,now(),$9,$10)
        ON CONFLICT(origin_key) DO NOTHING RETURNING id`,
      [randomUUID(),news.title,news.body,news.category,news.version,news.images,"command:" + interaction.id,
        interaction.user.id,guildId,channelId]);
      if (!row) return;
      await enqueueNews(db,row.id);
      await newsOperation(db,row.id,"discord_command",interaction.user.id);
    });
    await interaction.editReply("Новость опубликована на сайте и поставлена в очередь Discord.");
  }

  async function registerCommand() {
    const builder = new SlashCommandBuilder().setName("news").setDescription("Опубликовать новость RPM")
      .addStringOption(option => option.setName("title").setDescription("Заголовок").setRequired(true).setMaxLength(240))
      .addStringOption(option => option.setName("text").setDescription("Текст Markdown").setRequired(true).setMaxLength(6000))
      .addStringOption(option => option.setName("category").setDescription("Категория")
        .addChoices(...Object.entries(categories).map(([value,[name]]) => ({ name,value }))))
      .addStringOption(option => option.setName("version").setDescription("Версия").setMaxLength(40))
      .addStringOption(option => option.setName("image").setDescription("Публичная HTTPS-ссылка на изображение"));
    const existing = (await channel.guild.commands.fetch()).find(value => value.name === "news");
    if (existing) await existing.edit(builder);
    else await channel.guild.commands.create(builder);
  }

  async function catchUp() {
    await pool.query(`INSERT INTO rpm_discord_ingress(guild_id,channel_id) VALUES($1,$2) ON CONFLICT DO NOTHING`,
      [guildId,channelId]);
    const { rows:[window] } = await pool.query(`SELECT checked_at,clock_timestamp() AS through FROM rpm_discord_ingress
      WHERE guild_id=$1 AND channel_id=$2`,[guildId,channelId]);
    for await (const message of channelHistory(channel,window.checked_at.getTime())) {
      if (message.createdTimestamp <= window.through.getTime()) await importMessage(message);
    }
    await pool.query(`UPDATE rpm_discord_ingress SET checked_at=greatest(checked_at,$3)
      WHERE guild_id=$1 AND channel_id=$2`,[guildId,channelId,window.through]);
  }

  async function tick() {
    if (running || !client?.isReady()) return;
    running = true;
    try {
      if (!(await settings(pool)).enabled) return;
      channel ||= await getChannel(channelId);
      for (let count = 0; count < 10; count++) {
        if (!await runDiscordJob(pool,channel,client.user.id,owner,content)) break;
      }
      // Inspect a rotating batch of imported messages to catch edits and deletions during downtime.
      if (content) await catchUp();
      const { rows } = await pool.query(`SELECT * FROM (
        SELECT source_message_id AS id,true AS inbound FROM rpm_news WHERE guild_id=$1 AND channel_id=$2
          AND origin='discord' AND state='published' AND $4
        UNION ALL
        SELECT p.message_id,false FROM rpm_news_discord_parts p JOIN rpm_news n ON n.id=p.news_id
          WHERE p.guild_id=$1 AND p.channel_id=$2 AND n.state='published'
        ) messages WHERE id>$3 ORDER BY id LIMIT 3`,[guildId,channelId,reconcileAfter,content]);
      reconcileAfter = rows.at(-1)?.id || "";
      for (const { id,inbound } of rows) {
        try {
          const message = await channel.messages.fetch({message:id,cache:false,force:true});
          if (inbound) await importMessage(message);
        } catch (error) {
          if (!missingMessage(error)) throw error;
          await archiveDeleted({ id,guildId,channelId });
        }
      }
    } catch (error) {
      connectionError = failureCode(error);
      report(error);
    } finally { running = false; }
  }

  async function connect(withContent) {
    const intents = [GatewayIntentBits.Guilds,GatewayIntentBits.GuildMessages];
    if (withContent) intents.push(GatewayIntentBits.MessageContent);
    client = new Client({ intents,partials:[Partials.Message,Partials.Channel],allowedMentions:noMentions });
    content = withContent;
    client.on(Events.Error,report);
    client.on(Events.MessageCreate,message => importMessage(message).catch(report));
    client.on(Events.MessageUpdate,(_before,message) => importMessage(message,true).catch(error => {
      if (!missingMessage(error)) report(error);
    }));
    client.on(Events.MessageDelete,message => archiveDeleted(message).catch(report));
    client.on(Events.MessageBulkDelete,messages => {
      for (const message of messages.values()) archiveDeleted(message).catch(report);
    });
    client.on(Events.InteractionCreate,interaction => (interaction.isChatInputCommand() && interaction.commandName !== "news"
      ? accounts?.command(interaction) || Promise.resolve() : command(interaction)).catch(error => {
      report(error);
      if (interaction.deferred && !interaction.replied) {
        return interaction.editReply(interaction.commandName === "news"
          ? "Публикация не подтверждена. Проверьте раздел новостей." : "Данные временно недоступны.").catch(report);
      }
    }));
    const ready = AbortSignal.timeout(30000);
    const connected = once(client,Events.ClientReady,{ signal:ready });
    await Promise.all([client.login(token),connected]);
  }

  async function start() {
    const newsEnabled = enabled && configured;
    const accountsEnabled = accounts?.gateway && token && snowflake(guildId);
    if ((!newsEnabled && !accountsEnabled) || stopped) return;
    try {
      try {
        await connect(newsEnabled && wantsContent);
      } catch (error) {
        await client.destroy();
        if (!wantsContent || !/4014|disallowed intents/iu.test(String(error.message))) throw error;
        await connect(false);
      }
      connectionError = null;
      let nextNewsCheck = 0;
      const connectNews = async () => {
        nextNewsCheck = Date.now()+60000;
        try {
          channel = await getChannel(channelId);
          await registerCommand();
          connectionError = null;
        } catch (error) {
          channel = null;
          if (!accountsEnabled) throw error;
          connectionError = failureCode(error);
          report(error);
        }
      };
      if (newsEnabled) await connectNews();
      if (accountsEnabled) await accounts.register(client).catch(report);
      const work = () => {
        if (newsEnabled && channel) void tick();
        else if (newsEnabled && client.isReady() && Date.now() >= nextNewsCheck) void connectNews().catch(report);
        if (accountsEnabled) void accounts.tick(client);
      };
      timer = setInterval(work,15000).unref();
      work();
    } catch (error) {
      connectionError = failureCode(error);
      report(error);
      await client?.destroy();
      channel = null;
      if (!stopped) reconnect = setTimeout(start,60000).unref();
    }
  }

  return {
    start,
    stop() {
      stopped = true;
      clearTimeout(reconnect);
      clearInterval(timer);
      return client?.destroy();
    },
    settings: () => settings(pool),
    async status(check = false) {
      const config = await settings(pool);
      if (check && enabled && configured && config.enabled) channel = await getChannel(channelId);
      return {
        configured, enabled:enabled && config.enabled, paused:!config.enabled,
        ready:Boolean(client?.isReady() && channel), content:Boolean(content && client?.isReady()),
        guild:channel?.guild.name || null, channel:channel?.name || null,
        error:connectionError, testConfigured:snowflake(testId) && testId !== channelId,
        editors:config.editors
      };
    },
    async test() {
      if (!enabled || !(await settings(pool)).enabled || !snowflake(testId) || testId === channelId) return false;
      const target = await getChannel(testId);
      await target.send({ embeds:[{ title:"RPM Attorney Assistant", description:"Проверка Discord-интеграции.",color:0x71368a }],
        allowedMentions:noMentions });
      return true;
    }
  };
}
