BEGIN;

ALTER TABLE rpm_government_links
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'general';

INSERT INTO rpm_government_links(key,label,url,description,category)
SELECT seed.* FROM (VALUES
  ('court-claim-guide','Методичка по написанию иска в суд','https://docs.google.com/document/d/1SckHX4gRbKVaMtClJF19tpvoUPhXwmGbsR3TtSrXMHE/edit?tab=t.0#heading=h.bq6k9xm841fh','Как правильно оформить исковое заявление.','legal'),
  ('rpm-doc-generator','Сайт для оформления документов','https://rajannnnnnnnnnnnn.github.io/rpmdocs/','Удобный внешний генератор документов RPM.','documents'),
  ('south-government-discord','Discord государственных фракций SOUTH','https://discord.gg/9RKZz6wUUJ','Официальный Discord государственных фракций SOUTH.','discord'),
  ('south-municipality-discord','Discord Мэрии SOUTH','https://discord.gg/southmeriarpm','Официальный Discord Мэрии SOUTH.','discord'),
  ('lawyer','Аттестация адвоката','https://docs.google.com/forms/d/e/1FAIpQLSe6RMC69VBvFiSPnrXwsxbbAZo8bvoc9AjtTSVoz_7kqwYQYQ/viewform','Официальная форма аттестации адвоката RPM.','general')
) AS seed(key,label,url,description,category)
WHERE NOT EXISTS (SELECT 1 FROM rpm_government_links WHERE key=seed.key OR url=seed.url)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE rpm_workspace_favorites DROP CONSTRAINT IF EXISTS rpm_workspace_favorites_category_check;
ALTER TABLE rpm_workspace_favorites ADD CONSTRAINT rpm_workspace_favorites_category_check
  CHECK (category IN ('law','charter','document','case','question','government-link'));

COMMIT;
