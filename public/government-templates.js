const variants = { "мужской": "male", "женский": "female", "женская": "female" };

export function parseGovernmentCommands(text, { allLines = false } = {}) {
  const commands = { male: [], female: [] };
  let active;
  for (const raw of String(text ?? "").split(/\r\n|\n|\r/u)) {
    const line = raw.trim();
    const heading = line.match(/^(?:#{1,6}\s*)?(мужской|женский|женская)\s+вариант\s*[:.]?$/iu);
    if (heading) active = variants[heading[1].toLowerCase()];
    else if (line.startsWith("‼")) active = undefined;
    else if (active && line && (allLines || /^\/(?:me|do)\s+\S/u.test(line))) commands[active].push(line);
  }
  return commands;
}
