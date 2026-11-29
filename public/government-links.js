import { element, request } from "./workspace-common.js";

export const getGovernmentLinks = () => request("/api/workspace/government/links");
export const governmentExternalLink = (title, url) => element("a",title,{
  href:url,target:"_blank",rel:"noopener noreferrer",class:"gov-button"
});
const resourceUrls = {
  "court-claim-guide":"https://docs.google.com/document/d/1SckHX4gRbKVaMtClJF19tpvoUPhXwmGbsR3TtSrXMHE/edit?tab=t.0#heading=h.bq6k9xm841fh",
  "rpm-doc-generator":"https://rajannnnnnnnnnnnn.github.io/rpmdocs/",
  lawyer:"https://docs.google.com/forms/d/e/1FAIpQLSe6RMC69VBvFiSPnrXwsxbbAZo8bvoc9AjtTSVoz_7kqwYQYQ/viewform"
};

export async function mountGovernmentResources(container,keys) {
  try {
    const resources = await getGovernmentLinks();
    container.replaceChildren(...keys.flatMap(key => {
      const item = resources.find(entry => entry.key === key) || resources.find(entry => entry.url === resourceUrls[key]);
      return item ? [governmentExternalLink(item.label,item.url)] : [];
    }));
  } catch {
    container.textContent = "Внешние ресурсы временно недоступны.";
  }
}

export function openView() {
  return mountGovernmentResources(document.getElementById("referenceGovernmentResources"),["court-claim-guide","lawyer"]);
}
