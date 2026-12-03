import { createHash, randomBytes } from "node:crypto";
import { requestLimit } from "./request-limits.js";

const endpoint = "/api/guest-support";
const digest = value => createHash("sha256").update(value).digest("hex");
const categories = ["account","payment","technical","other"];
const bounded = (value,min,max) => typeof value === "string" && value.trim().length >= min && value.length <= max && !value.includes("\0");
function screenshot(value) {
  if (typeof value !== "string" || value.length > 1_400_000 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value)) return null;
  const bytes = Buffer.from(value,"base64");
  if (bytes.length > 1_048_576 || bytes.toString("base64") !== value) return null;
  if (bytes.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex")) &&
      bytes.subarray(-12).equals(Buffer.from("0000000049454e44ae426082","hex"))) return {bytes,type:"png"};
  if (bytes.subarray(0,3).equals(Buffer.from("ffd8ff","hex")) &&
      bytes.subarray(-2).equals(Buffer.from("ffd9","hex"))) return {bytes,type:"jpg"};
  return null;
}

export function registerGuestSupport(app,pool) {
  const guest = async (req,res,next) => {
    res.set({ "Cache-Control":"no-store", "Referrer-Policy":"no-referrer" });
    if (req.get("Sec-Fetch-Site") === "cross-site") return res.sendStatus(403);
    if (req.method === "POST" && !req.is("application/json")) return res.sendStatus(415);
    next();
  };
  const lookup = async (req,res,next) => {
    const token = req.get("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/u)?.[1];
    if (!token) return res.sendStatus(404);
    const {rows:[ticket]} = await pool.query(`SELECT id,subject,status,created_at FROM rpm_support_tickets
      WHERE guest_token_hash=$1 AND customer_deleted_at IS NULL`,[digest(token)]);
    if (!ticket) return res.sendStatus(404);
    req.supportTicket = ticket;
    next();
  };
  const limiter = (bucket,count) => requestLimit(pool,bucket,count,60000,{identify:req=>"ip:"+req.ip});
  app.use(endpoint,guest);
  app.post(endpoint,limiter("guest-support:create",3),async (req,res) => {
    const {nickname,contact="",category,subject,message,image} = req.body || {};
    const attachment = image === undefined ? null : screenshot(image);
    if (!bounded(nickname,2,64) || !bounded(contact,0,180) || !categories.includes(category) ||
      !bounded(subject,3,120) || !bounded(message,3,4000) || (image !== undefined && !attachment)) return res.status(400).json({error:"Проверьте поля обращения и скриншот PNG или JPEG до 1 МБ."});
    const token = randomBytes(32).toString("base64url");
    const {rows:[ticket]} = await pool.query(`WITH ticket AS (
      INSERT INTO rpm_support_tickets(user_id,subject,guest_nickname,guest_contact,category,guest_token_hash,last_message_at,guest_attachment,guest_attachment_type)
      VALUES(NULL,$1,$2,$3,$4,$5,NOW(),$7,$8) RETURNING id
    ), initial AS (
      INSERT INTO rpm_support_messages(ticket_id,sender_type,sender_label,message)
      SELECT id,'customer',$2,$6 FROM ticket
    ) SELECT id FROM ticket`,[subject.trim(),nickname.trim(),contact.trim() || null,category,digest(token),message.trim(),attachment?.bytes || null,attachment?.type || null]);
    res.status(201).json({id:ticket.id,url:"/support/guest#"+token});
  });
  app.get(endpoint+"/thread",limiter("guest-support:read",90),lookup,async (req,res) => {
    const {rows:messages} = await pool.query(`SELECT id,sender_type,sender_label,message,created_at
      FROM rpm_support_messages WHERE ticket_id=$1 ORDER BY created_at,id`,[req.supportTicket.id]);
    res.json({ticket:req.supportTicket,messages});
  });
  app.post(endpoint+"/thread",limiter("guest-support:reply",10),lookup,async (req,res) => {
    const {message} = req.body || {};
    if (!bounded(message,3,4000)) return res.status(400).json({error:"Введите сообщение до 4000 символов."});
    const result = await pool.query(`WITH ticket AS (
      UPDATE rpm_support_tickets SET status='open',updated_at=NOW(),last_message_at=NOW()
      WHERE id=$1 AND status<>'closed' AND customer_deleted_at IS NULL RETURNING id,guest_nickname
    ) INSERT INTO rpm_support_messages(ticket_id,sender_type,sender_label,message)
      SELECT id,'customer',guest_nickname,$2 FROM ticket RETURNING id`,[req.supportTicket.id,message.trim()]);
    if (!result.rowCount) return res.status(409).json({error:"Обращение закрыто."});
    res.sendStatus(204);
  });
}
