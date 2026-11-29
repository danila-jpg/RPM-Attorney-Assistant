import { randomUUID } from "node:crypto";

const path = "/api/workspace/roleplay";
const variants = ["male","female","universal"];
const lineTypes = ["speech","me","mee","do","todo","try","shout","n","command","text"];
const todoPattern = /^\S(?:.*\S)? : \S.*$/u;
const text = (value,max) => typeof value === "string" && value.length <= max && !value.includes("\0");
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
function valid(data) {
  return data && text(data.title,120) && data.title.trim() && text(data.description,500) &&
    text(data.category,80) && text(data.icon,24) && text(data.source,250) &&
    Array.isArray(data.roles) && data.roles.length <= 20 && data.roles.every(role => text(role,70)) &&
    Number.isInteger(data.order) && Math.abs(data.order) <= 100000 &&
    variants.every(key => Array.isArray(data[key]) && data[key].length <= 500 &&
      data[key].every(line => line && lineTypes.includes(line.type) && text(line.text,1600) &&
        line.text.trim() && !/[\r\n]/u.test(line.text) && (line.type !== "todo" || todoPattern.test(line.text)) &&
        (line.type !== "command" || /^\/[a-z][a-z0-9_]*(?:\s|$)/iu.test(line.text)))) &&
    variants.some(key => data[key].length);
}

export default function registerRoleplay(app,{pool,route}) {
  const fields = "id,shared,archived,revision,data,updated_at";
  const owner = req => req.adminSessionVerified && req.isOwner;
  app.get(path+"/preference",route(async (req,res) => {
    const {rows:[row]} = await pool.query("SELECT variant FROM rpm_roleplay_preferences WHERE user_id=$1",[req.userId]);
    res.set("Cache-Control","no-store").json({variant:row?.variant || "male"});
  }));
  app.put(path+"/preference",route(async (req,res) => {
    const {variant} = req.body || {};
    if (variant !== "male" && variant !== "female") return res.sendStatus(400);
    await pool.query(`INSERT INTO rpm_roleplay_preferences(user_id,variant) VALUES($1,$2)
      ON CONFLICT(user_id) DO UPDATE SET variant=EXCLUDED.variant`,[req.userId,variant]);
    res.json({variant});
  }));
  app.get(path,route(async (req,res) => {
    const {rows} = await pool.query(`SELECT ${fields} FROM rpm_roleplay_library
      WHERE (user_id=$1 AND NOT shared) OR (shared AND (NOT archived OR $2::boolean))
      ORDER BY (data->>'order')::int,updated_at DESC`,[req.userId,Boolean(owner(req))]);
    res.json(rows.filter(row => row.shared || !row.archived));
  }));
  function save(create) {
    return route(async (req,res) => {
      const {data,shared=false,archived=false,revision} = req.body || {};
      if (typeof shared !== "boolean" || typeof archived !== "boolean" || !valid(data) ||
          JSON.stringify(data).length > 180000 || (!create && (!uuid.test(req.params.id) || !Number.isInteger(revision)))) {
        return res.status(400).json({error:"Проверьте название, варианты и строки отыгровки."});
      }
      if (shared && !owner(req)) return res.status(403).json({error:"Общую библиотеку редактирует владелец."});
      const id = create ? randomUUID() : req.params.id;
      const values = [id,req.userId,shared,archived,JSON.stringify(data)];
      const sql = create ?
        "INSERT INTO rpm_roleplay_library(id,user_id,shared,archived,data) VALUES($1,$2,$3,$4,$5::jsonb)" :
        `UPDATE rpm_roleplay_library SET archived=$4,data=$5::jsonb,updated_at=now(),revision=revision+1,
         history=history || jsonb_build_array(jsonb_build_object('data',data,'revision',revision,'archived',archived,'saved_at',updated_at))
         WHERE id=$1 AND shared=$3 AND revision=$6 AND (user_id=$2 OR (shared AND $7::boolean))`;
      const {rows:[item]} = await pool.query(sql + " RETURNING " + fields,
        create ? values : [...values,revision,Boolean(owner(req))]);
      if (!item) return res.status(409).json({error:"Отыгровка недоступна или изменилась. Обновите список."});
      res.status(create ? 201 : 200).json(item);
    });
  }
  app.post(path,save(true));
  app.put(path+"/:id",save(false));
  app.get(path+"/:id/history",route(async (req,res) => {
    if (!uuid.test(req.params.id)) return res.sendStatus(404);
    const {rows:[row]} = await pool.query(`SELECT history FROM rpm_roleplay_library
      WHERE id=$1 AND ((user_id=$2 AND NOT shared) OR (shared AND $3::boolean))`,
      [req.params.id,req.userId,Boolean(owner(req))]);
    if (!row) return res.status(404).json({error:"История недоступна."});
    res.json(row.history);
  }));

}
