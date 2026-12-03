import { element } from "./workspace-common.js";

function luminance(value) {
  const values = value.startsWith("#")
    ? value.slice(1).match(/.{2}/g)?.map(part => parseInt(part,16))
    : value.match(/[\d.]+/g)?.slice(0,3).map(Number);
  if (!values || values.length !== 3 || values.some(channel => channel > 255 || !Number.isFinite(channel))) return null;
  return values.reduce((sum,channel,index) => {
    const normalized = channel/255;
    return sum+[0.2126,0.7152,0.0722][index]*(normalized <= .04045 ? normalized/12.92 : ((normalized+.055)/1.055)**2.4);
  },0);
}

export function renderRich(target, html) {
  const parsed = new DOMParser().parseFromString(html,"text/html");
  target.replaceChildren(...parsed.body.childNodes);
  target.classList.add("announcement-rich");
}

export function ensureContrast(target) {
  const style = getComputedStyle(target);
  const background = style.getPropertyValue("--announcement-background").trim() || style.getPropertyValue("--panel").trim();
  let corrected = false;
  const visit = (parent, backdrop) => {
    for (const child of parent.children) {
      const own = child.style.backgroundColor;
      const back = own || backdrop;
      const a = luminance(getComputedStyle(child).color), b = luminance(back);
      if (a !== null && b !== null && (Math.max(a,b)+.05)/(Math.min(a,b)+.05) < 4.5) {
        child.style.setProperty("color",b>.179?"#000000":"#ffffff");
        corrected=true;
      }
      visit(child,back);
    }
  };
  visit(target,background);
  return corrected;
}

export function richNotice(notice) {
  const detail = element("details");
  detail.append(element("summary","Открыть объявление"));
  const body = element("div");
  renderRich(body,notice.richHtml);
  detail.append(body);
  detail.addEventListener("toggle",() => { if (detail.open) ensureContrast(body); });
  return detail;
}
