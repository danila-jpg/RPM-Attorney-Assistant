import { discordIcon } from "./discord-icon.js";

const links = document.querySelectorAll("[data-discord]");
for (const link of links) link.insertAdjacentHTML("afterbegin", discordIcon);
if (links.length) {
  try {
    const response = await fetch("/api/public/community");
    const { discordUrl } = response.ok ? await response.json() : {};
    if (/^https:\/\/discord\.gg\/[A-Za-z0-9-]+$/u.test(discordUrl)) {
      for (const link of links) link.href = discordUrl;
    }
  } catch {
    // Keep the embedded invitation while settings are unavailable.
  }
}
