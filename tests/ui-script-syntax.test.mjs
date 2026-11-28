import fs from "node:fs";
import vm from "node:vm";
import { spawnSync } from "node:child_process";

function listHtml(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return listHtml(file);
    return entry.isFile() && entry.name.toLowerCase().endsWith(".html") ? [file] : [];
  });
}

let checked = 0;

for (const filename of listHtml(".")) {
  if (filename.includes("/.git/") || filename.includes("/.workspace-test/")) continue;
  if (/(?:^|[\\/])[^\\/]*(?:\.backup(?:-|\.)|_backup(?:_|\.)|backup_)[^\\/]*\.html$/i.test(filename)) continue;
  const html = fs.readFileSync(filename, "utf8");
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  for (const match of scripts) {
  const attributes = match[1] || "";
  const code = match[2] || "";

  if (/\bsrc\s*=/i.test(attributes) || !code.trim()) continue;
  const type = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attributes);
  const language = (type?.slice(1).find(value => value !== undefined) || "").trim().toLowerCase();
  if (language && !["module", "text/javascript", "application/javascript"].includes(language)) continue;

  const start = match.index + match[0].indexOf(">") + 1;
  const lineOffset = html.slice(0, start).split("\n").length - 1;
  if (language === "module") {
    const result = spawnSync(process.execPath, ["--input-type=module", "--check"], {
      input: "\n".repeat(lineOffset) + code,
      encoding: "utf8"
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr.replace("[stdin]", filename));
  } else {
    new vm.Script(code, { filename, lineOffset });
  }
  checked++;
}

}

if (!checked) throw new Error("В HTML не найдено встроенных JavaScript-скриптов.");
console.log(`PASS: ${checked} inline JavaScript scripts in HTML files parsed successfully`);
