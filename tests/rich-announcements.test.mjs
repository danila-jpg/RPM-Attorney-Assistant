import test from "node:test";
import assert from "node:assert/strict";
import { cleanAnnouncement } from "../rich-announcements.js";

test("rich announcements retain safe formatting and remove executable content", () => {
  const {html,plain}=cleanAnnouncement('<h2>Новости</h2><strong><em><span style="color:#8b5cf6;font-size:24px;position:fixed">Привет</span></em></strong><a href="javascript:alert(1)" onclick="alert(1)">Ссылка</a><script>alert(1)</script><iframe src="https://example.com"></iframe>',"html");
  assert.match(html,/<h2>Новости<\/h2>/u);
  assert.match(html,/<strong><em><span style="color:#8b5cf6;font-size:24px">Привет/u);
  assert.doesNotMatch(html,/javascript|onclick|<script|<iframe|position/u);
  assert.match(plain,/Новости/u);
  assert.doesNotMatch(plain,/<strong|alert\(1\)/u);
});
test("Markdown retains limited HTML styling through explicit extensions", () => {
  const {html}=cleanAnnouncement('## Заголовок\n\n**Жирный** <u>Подчёркнутый</u> <span style="background-color:#ff0000">Фон</span>',"markdown");
  assert.match(html,/<h2>Заголовок<\/h2>/u);
  assert.match(html,/<strong>Жирный<\/strong>/u);
  assert.match(html,/<u>Подчёркнутый<\/u>/u);
  assert.match(html,/background-color:#ff0000/u);
});
