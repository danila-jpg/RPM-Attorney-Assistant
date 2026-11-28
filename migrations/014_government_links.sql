BEGIN;

CREATE TABLE IF NOT EXISTS rpm_government_links (
  key text PRIMARY KEY,
  label text NOT NULL,
  url text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO rpm_government_links(key,label,url) VALUES
  ('parole-blacklist','Чёрный список УДО','https://discord.com/channels/1511434759664828518/1511632380509683732'),
  ('families','Список семей','https://discord.com/channels/1511434759664828518/1511726124772884652'),
  ('secretary','Аттестация секретаря','https://docs.google.com/forms/d/e/1FAIpQLSeBOwk0AQlyHNw0j9jsPxLU3uRyIxw8NLjga9r8KTacXbhh_Q/viewform?usp=dialog'),
  ('chair','Аттестация председателя','https://docs.google.com/forms/d/e/1FAIpQLSe_6wzeJNLFuYpkpKEjCeUmPNKYkSEIMknxPVN3iQIL0J_i4Q/viewform?usp=publish-editor')
ON CONFLICT (key) DO NOTHING;

COMMIT;
