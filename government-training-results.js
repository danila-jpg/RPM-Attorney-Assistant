const endpoint = "/api/workspace/government/training-results";
export const trainingRoles = Object.freeze({
  secretary:"Секретарь",chair:"Председатель",lawyer:"Адвокат",employee:"Сотрудник Мэрии",manager:"Руководитель отдела"
});

export function trainingResult(attempt) {
  if (!attempt.government_role || attempt.mode === "cards" || !attempt.completed_at) return null;
  const total = attempt.questions.length;
  const correct = Object.values(attempt.answers).filter(answer => answer.correct === true).length;
  const score = total ? Math.round(correct * 100 / total) : 0;
  return { role:attempt.government_role,score,correct,errors:total-correct,total,passingScore:attempt.passing_score,
    seconds:Math.max(0,Math.floor((new Date(attempt.completed_at)-new Date(attempt.created_at))/1000)) };
}

const csvField = value => {
  const text = String(value ?? "");
  return '"' + (/^\s*[=+@-]/u.test(text) ? "'" : "") + text.replaceAll('"','""') + '"';
};

export default function registerGovernmentTrainingResults(app,{pool,route}) {
  const owner = (req,res,next) => {
    if (req.adminSessionVerified && req.isOwner) return next();
    res.status(403).json({error:"Доступно владельцу."});
  };
  app.get(endpoint + "/settings",owner,route(async (_req,res) => {
    const {rows} = await pool.query("SELECT role,passing_score FROM rpm_government_training_settings ORDER BY role");
    res.json(rows.map(item => ({...item,title:trainingRoles[item.role]})));
  }));
  app.put(endpoint + "/settings/:role",owner,route(async (req,res) => {
    const { role } = req.params;
    const score = req.body?.score;
    if (!Object.hasOwn(trainingRoles,role) || !Number.isInteger(score) || score < 0 || score > 100) {
      return res.status(400).json({error:"Выберите профиль и балл от 0 до 100."});
    }
    await pool.query("UPDATE rpm_government_training_settings SET passing_score=$2 WHERE role=$1",[role,score]);
    res.json({role,passing_score:score});
  }));
  async function results(req,res,csv) {
    const { q = "", role = "" } = req.query;
    if (typeof q !== "string" || q.length > 120 || typeof role !== "string" || (role && !Object.hasOwn(trainingRoles,role))) {
      return res.status(400).json({error:"Проверьте фильтры."});
    }
    const {rows} = await pool.query(`WITH scored AS (
      SELECT a.id,a.user_id,a.government_role,a.passing_score,a.completed_at,COALESCE(u.rp_nickname,u.username) AS nickname,
        ROUND(100.0 * (SELECT count(*) FROM jsonb_each(a.answers) AS answer WHERE answer.value->'correct'='true'::jsonb) /
          GREATEST(1,jsonb_array_length(a.questions)))::int AS score,
        GREATEST(0,FLOOR(EXTRACT(EPOCH FROM a.completed_at-a.created_at)))::int AS seconds
      FROM rpm_training_attempts a JOIN rpm_users u ON u.id=a.user_id
      WHERE a.government_role IS NOT NULL AND a.completed_at IS NOT NULL AND a.mode<>'cards'
        AND ($1='' OR strpos(lower(COALESCE(u.rp_nickname,u.username)),lower($1))>0)
        AND ($2='' OR a.government_role=$2)
    ) SELECT nickname,government_role,passing_score,score,seconds,completed_at,
      count(*) OVER group_results AS attempts,max(score) OVER group_results AS best,
      round(avg(score) OVER group_results,1) AS average
    FROM scored WINDOW group_results AS (PARTITION BY user_id,government_role)
    ORDER BY completed_at DESC,id DESC LIMIT 1000`,[q.trim(),role]);
    const data = rows.map(item => ({...item,title:trainingRoles[item.government_role]}));
    if (!csv) return res.json(data);
    const headings = ["RP-никнейм","Тренировочная аттестация","Балл","Попытки","Лучший","Средний","Секунды","Дата"];
    const lines = data.map(item => [item.nickname,item.title,item.score,item.attempts,item.best,item.average,item.seconds,
      new Date(item.completed_at).toISOString()]);
    res.attachment("rpm-training-results.csv").type("text/csv").send("\uFEFF"+[headings,...lines].map(line => line.map(csvField).join(",")).join("\r\n"));
  }
  app.get(endpoint,owner,route((req,res) => results(req,res,false)));
  app.get(endpoint + "/export.csv",owner,route((req,res) => results(req,res,true)));
}
