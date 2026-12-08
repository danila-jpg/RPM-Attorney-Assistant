import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { MessageType } from "discord.js";
import { acceptsMessage, archiveDiscordMessage, persistDiscordMessage, runDiscordJob } from "../discord-news.js";
import { newsEmbeds, renderNews, splitNews, validateNews } from "../news-content.js";
import { historicalNews } from "../news-history.js";
import { saveOwnedNews, transaction } from "../news-store.js";

const guild = "100000000000000001";
const channelId = "100000000000000002";
const owner = "100000000000000003";
const editor = "100000000000000004";
const bot = "100000000000000005";
const input = { title:"RPM",body:"**Новость**",category:"community",version:"0.13.0",images:[] };

test("only authorized human authors in the selected news channel are accepted", () => {
  const message = { guildId:guild,channelId,type:MessageType.Default,author:{ id:owner,bot:false } };
  const allowed = value => Boolean(acceptsMessage(value,guild,channelId,owner,[editor]));
  assert.equal(allowed(message),true);
  assert.equal(allowed({ ...message,author:{ id:editor } }),true);
  for (const changes of [{ guildId:editor },{ channelId:editor },{ author:{ id:bot } },
    { webhookId:editor },{ author:{ id:owner,bot:true } },{ type:MessageType.ChannelPinnedMessage }]) {
    assert.equal(allowed({ ...message,...changes }),false);
  }
});

test("Markdown is rendered safely and long embeds retain Unicode, links and ordering", () => {
  const body = "🟣 **Новости** [Сайт](https://example.com)\n".repeat(513) + "Конец";
  const article = { ...input,id:randomUUID(),body,published_at:"2026-12-07" };
  assert.equal(splitNews(body).join(""),body);
  const embeds = newsEmbeds(article);
  assert.ok(embeds.every(embed => !JSON.stringify(embed).includes(article.id)));
  assert.equal(new Set(embeds.map(embed => embed.url)).size,embeds.length);
  assert.ok(embeds.length > 1);
  assert.equal(embeds.map(embed => embed.description).join(""),body);
  assert.ok(embeds.every(embed => embed.description.length < 4096 && !/[\uD800-\uDBFF]$/u.test(embed.description)));
  const code = newsEmbeds({ ...article,body:"```js\n" + "console.log('RPM');\n".repeat(300) + "```" });
  assert.equal(code.length,2);
  assert.ok(code.every(part => part.description.startsWith("```js\n") && part.description.endsWith("```")));
  const html = renderNews({ ...article,title:'<img onerror="x">',body:"**Текст** <script>alert(1)</script> [x](javascript:alert(1))" });
  assert.match(html,/<strong>Текст<\/strong>/u);
  assert.doesNotMatch(html,/<script|href="javascript:|<img /u);
  assert.equal(validateNews({ ...input,images:["javascript:alert(1)"] }),null);
  assert.deepEqual(historicalNews.map(row => row.date),historicalNews.map(row => row.date).sort());
  assert.equal(new Set(historicalNews.map(row => row.version)).size,historicalNews.length);
  for (const entry of historicalNews) {
    const historical = { ...article,...entry,origin:"history",images:[],published_at:entry.date };
    const [embed] = newsEmbeds(historical);
    assert.match(embed.description,/^### Что изменилось\n\n- /u);
    assert.ok(embed.footer.text.includes(entry.date));
    assert.equal(embed.timestamp,undefined);
    assert.match(renderNews(historical),/<ul>/u);
  }
});

const testTools = process.env.WORKSPACE_TEST_TOOLS
  ? pathToFileURL(resolve(process.env.WORKSPACE_TEST_TOOLS) + sep)
  : new URL("../.workspace-test/node_modules/",import.meta.url);
const pgliteModule = new URL("@electric-sql/pglite/dist/index.js",testTools);
const hasPostgres = await access(pgliteModule).then(() => true,() => false);

test("PostgreSQL queue recovers a sent part after a failed transaction, edits, archives and skips historical duplicates", {
  skip:!hasPostgres
},async t => {
  const { PGlite } = await import(pgliteModule);
  const db = new PGlite();
  t.after(() => db.close());
  const migration = await readFile(new URL("../migrations/030_discord_news.sql",import.meta.url),"utf8");
  const formatMigration = await readFile(new URL("../migrations/031_news_embed_format.sql",import.meta.url),"utf8");
  await db.exec(migration);
  await db.exec(migration);
  await db.exec(formatMigration);
  const pool = { connect:async () => ({ query:db.query.bind(db),release() {} }) };
  const id = randomUUID();
  const flags = { state:"published",site:true,discord:true,notice:false };
  const save = (versionAt,news,state = flags) => transaction(pool,client => saveOwnedNews(client,id,versionAt,news,state,"1"));
  const body = "Ж".repeat(7500);
  assert.equal(await save(null,{ ...input,body }),id);
  const saved = () => db.query("SELECT * FROM rpm_news WHERE id=$1",[id]).then(result => result.rows[0]);
  const job = () => db.query("SELECT * FROM rpm_news_discord_jobs WHERE news_id=$1",[id]).then(result => result.rows[0]);
  const messages = new Map();
  let nextId = 100000000000000100n;
  let sends = 0;
  let offlineAt = 2;
  const channel = {
    id:channelId,guildId:guild,
    messages:{
      async fetch() { return messages; },
      async edit(messageId,payload) { messages.get(messageId).embeds = payload.embeds; },
      async delete(messageId) { messages.delete(messageId); }
    },
    async send(payload) {
      sends++;
      if (sends === offlineAt) throw Object.assign(new Error("Unavailable"),{ code:"ECONNRESET" });
      assert.deepEqual(payload.allowedMentions.parse,[]);
      assert.equal(payload.enforceNonce,true);
      const message = { id:String(nextId++),author:{ id:bot,bot:true },guildId:guild,channelId,type:MessageType.Default,
        content:"",embeds:payload.embeds,createdTimestamp:Date.now() };
      messages.set(message.id,message);
      return message;
    }
  };
  await runDiscordJob(pool,channel,bot,owner);
  assert.equal(messages.size,1);
  assert.equal((await job()).status,"pending");
  assert.equal((await job()).attempts,1);
  assert.equal(await runDiscordJob(pool,channel,bot,owner),false);
  await db.query("UPDATE rpm_news_discord_jobs SET next_at=now()");
  offlineAt = 0;
  await runDiscordJob(pool,channel,bot,owner);
  assert.equal(messages.size,2);
  assert.equal(sends,3);
  assert.equal((await job()).status,"synced");
  assert.equal(await runDiscordJob(pool,channel,bot,owner),false);
  const first = messages.keys().next().value;
  await db.query("UPDATE rpm_news_discord_jobs SET embed_format=0 WHERE news_id=$1",[id]);
  messages.get(first).embeds[0].footer.text += " · RPM:" + id + ":0";
  await db.exec(formatMigration);
  await db.exec(formatMigration);
  assert.equal((await job()).edit_only,true);
  await runDiscordJob(pool,channel,bot,owner,false);
  assert.equal(sends,3);
  assert.ok(messages.has(first));
  assert.doesNotMatch(messages.get(first).embeds[0].footer.text,/RPM:/u);
  const previous = String((await saved()).revision);
  assert.equal(await save(previous,input),id);
  assert.equal(await save(previous,input),null);
  await runDiscordJob(pool,channel,bot,owner);
  assert.deepEqual([...messages.keys()],[first]);
  assert.equal(messages.get(first).embeds[0].description,input.body);
  await save(String((await saved()).revision),input,{ ...flags,state:"archived" });
  await runDiscordJob(pool,channel,bot,owner);
  assert.equal(messages.size,0);

  const old = historicalNews[0];
  const historicalId = randomUUID();
  const existing = { id:String(nextId++),author:{id:owner},guildId:guild,channelId,type:MessageType.Default,
    content:"RPM v" + old.version,embeds:[],createdTimestamp:Date.now() };
  messages.set(existing.id,existing);
  await db.query(`INSERT INTO rpm_news(id,title,body,category,version,origin,state,on_discord,origin_key,published_at)
    VALUES($1,$2,$3,$4,$5,'history','published',true,$6,$7)`,
  [historicalId,old.title,old.body,old.category,old.version,"history:" + old.version,old.date]);
  await db.query("INSERT INTO rpm_news_discord_jobs(news_id) VALUES($1)",[historicalId]);
  assert.equal(await runDiscordJob(pool,channel,bot,owner,false),false);
  await runDiscordJob(pool,channel,bot,owner,true);
  const { rows:[row] } = await db.query("SELECT source_message_id FROM rpm_news WHERE id=$1",[historicalId]);
  assert.equal(row.source_message_id,existing.id);
  assert.equal(messages.size,1);
  assert.equal(sends,3);

  const incoming = {
    ...existing,id:String(nextId++),content:"# Incoming v0.13.0\n**First revision**",attachments:new Map(),
    createdAt:new Date(),createdTimestamp:Date.now()
  };
  await persistDiscordMessage(pool,incoming);
  await persistDiscordMessage(pool,incoming);
  const inbound = () => db.query("SELECT * FROM rpm_news WHERE origin_key=$1",["message:" + incoming.id])
    .then(result => result.rows[0]);
  const imported = await inbound();
  assert.equal(imported.title,"Incoming v0.13.0");
  assert.equal(imported.on_site,true);
  assert.equal(imported.on_discord,false);
  assert.equal(Number(imported.revision),1);
  await persistDiscordMessage(pool,{ ...incoming,content:"Edited",editedTimestamp:incoming.createdTimestamp + 10 });
  await persistDiscordMessage(pool,incoming);
  assert.equal((await inbound()).id,imported.id);
  assert.equal((await inbound()).body,"Edited");
  assert.equal((await inbound()).notice_sent_at,null);
  assert.equal((await db.query("SELECT count(*)::int AS count FROM rpm_news_discord_jobs WHERE news_id=$1",[imported.id])).rows[0].count,0);
  await archiveDiscordMessage(pool,incoming);
  await persistDiscordMessage(pool,{ ...incoming,content:"Delayed",editedTimestamp:incoming.createdTimestamp + 20 });
  assert.equal((await inbound()).state,"archived");
  assert.equal((await inbound()).body,"Edited");

  await save(String((await saved()).revision),{ ...input,body });
  await runDiscordJob(pool,channel,bot,owner);
  const deleted = [...messages.values()].find(message => message.author.id === bot);
  messages.delete(deleted.id);
  await archiveDiscordMessage(pool,deleted);
  await runDiscordJob(pool,channel,bot,owner);
  assert.equal((await saved()).state,"archived");
  assert.deepEqual([...messages.keys()],[existing.id]);
  assert.equal((await saved()).notice_sent_at,null);
});
