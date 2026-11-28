import { readdir, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";

const ignoredDirectories = new Set([".git", ".idea", ".workspace-test", "node_modules", "rpm-laws-release", "rpm-public-release", "legal-crm-2", "backups"]);
const ignoredFile = /(?:\.backup(?:-|\.)|_backup(?:_|\.)|backup_)/i;
const files = [];

async function walk(directory = ".") {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!ignoredDirectories.has(entry.name)) await walk(file);
    } else if (entry.isFile() && !ignoredFile.test(entry.name)) {
      files.push(file);
    }
  }
}

await walk();
let checked = 0;
const failures = [];

for (const file of files) {
  const ext = path.extname(file).toLowerCase();
  if ([".js", ".mjs", ".cjs"].includes(ext)) {
    const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    if (result.status !== 0) failures.push(`${file}: ${(result.stderr || result.error?.message || "Node syntax check failed").trim()}`);
    else checked++;
  } else if (ext === ".ts") {
    const result = spawnSync(process.execPath, ["--experimental-strip-types", "--check", file], { encoding: "utf8" });
    if (result.status !== 0) failures.push(`${file}: ${(result.stderr || result.error?.message || "TypeScript syntax check failed").trim()}`);
    else checked++;
  } else if (ext === ".json") {
    try { JSON.parse(await readFile(file, "utf8")); checked++; }
    catch (error) { failures.push(`${file}: ${error.message}`); }
  } else if (ext === ".py") {
    const result = spawnSync("python", ["-c", "import ast,sys; ast.parse(open(sys.argv[1], encoding='utf-8').read(), filename=sys.argv[1])", file], { encoding: "utf8" });
    if (result.status !== 0) failures.push(`${file}: ${(result.stderr || result.error?.message || "Python syntax check failed").trim()}`);
    else checked++;
  } else if (ext === ".sql") {
    const sql = (await readFile(file, "utf8")).trim();
    const executable = sql.replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/g, "");
    if (!/^BEGIN;\s*[\s\S]+\s*COMMIT;$/i.test(executable)) failures.push(`${file}: expected a bounded BEGIN/COMMIT transaction`);
    else checked++;
  }
}

if (failures.length) {
  console.error(failures.join("\n\n"));
  process.exitCode = 1;
} else {
  console.log(`PASS: ${checked} JavaScript, TypeScript, Python, JSON and SQL source files checked.`);
}
