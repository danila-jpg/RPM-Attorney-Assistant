// Match inflected terms and common RPM names against the wording of the acts.
const aliases = [
  [/цпд|\bcpd\b|полицейск[а-я]* (?:участ|департамент)[а-я]*|полици[яию]/u, ["cpd", "цпд", "полицейский участок", "полицейского департамента"]],
  [/(?:парков|паркинг|стоянк)[а-я]*/u, ["парков", "паркинг", "стоянк"]],
  [/(?:адвокат|защитник)[а-я]*/u, ["адвокат", "защитник"]],
  [/фбр|\bfbi\b/u, ["фбр", "fbi"]],
  [/сизо|следственн[а-я]* изолятор/u, ["сизо", "следственный изолятор"]],
  [/кпп|контрольно[ -]пропускн[а-я]* пункт[а-я]*/u, ["кпп", "контрольно-пропускной пункт"]],
  [/епк|един[а-я]* процессуальн[а-я]* кодекс[а-я]*/u, ["епк", "единый процессуальный кодекс"]],
  [/(?<![а-я])ук(?![а-я])|уголовн[а-я]* кодекс[а-я]*/u, ["уголовный кодекс"]],
  [/(?<![а-я])ак(?![а-я])|административн[а-я]* кодекс[а-я]*/u, ["административный кодекс"]]
];
const common = /^(могу|можно|может|должен|должна|как|где|какие|какой|какая|когда|если|имею|мне|находиться|пользоваться|разрешено|запрещено|право)$/u;

export function referenceTerms(query) {
  const matchingAliases = aliases.filter(([pattern]) => pattern.test(query));
  const remaining = matchingAliases.reduce((text, [pattern]) =>
    text.replace(new RegExp(pattern.source, "gu"), " "), query);
  const words = remaining.match(/[а-яa-z0-9]{3,}/gu) || [];
  const groups = matchingAliases.map(([, terms]) => terms);
  return { groups, words: [...new Set([
    ...words.filter(word => !common.test(word)),
    ...groups.flat()
  ])] };
}
