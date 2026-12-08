const accountNavigation = document.querySelector(".account-nav");
const accountSections = new Map([
  ["overview", "overview"], ["profileForm", "profilePanel"], ["linkedAccounts", "linkedAccounts"], ["appearanceSettings", "appearancePanel"],
  ["accountLicense", "accountLicense"], ["renewalSection", "renewalSection"], ["casesSection", "casesSection"],
  ["releaseRewards", "releaseRewards"], ["devices", "devicesPanel"], ["passwordForm", "securityPanel"], ["supportSection", "supportSection"]
]);
function showAccountSection() {
  const requested = location.hash.slice(1);
  const selected = accountSections.has(requested) ? requested : "overview";
  for (const [hash, id] of accountSections) {
    document.getElementById(id).hidden = hash !== selected;
  }
  for (const link of accountNavigation.querySelectorAll("a")) {
    if (link.hash === "#" + selected) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("hashchange", showAccountSection);
showAccountSection();

for (const [source, target] of [["nickname", "overviewNickname"], ["licenseStatus", "overviewLicense"], ["expires", "overviewExpires"]]) {
  const value = document.getElementById(source);
  const summary = document.getElementById(target);
  const update = () => { summary.textContent = value.textContent; };
  new MutationObserver(update).observe(value, { childList: true, characterData: true, subtree: true });
  update();
}
