import sanitizeHtml from "sanitize-html";
import MarkdownIt from "markdown-it";

const markdown = new MarkdownIt({ html: true, breaks: true });
const hex = /^#[\da-f]{6}$/iu;
const color = [hex, /^rgb\(\d{1,3},\s*\d{1,3},\s*\d{1,3}\)$/u];
const styles = { color, "background-color":color, "font-size":[/^(?:12|14|16|18|20|24|28|32)px$/u],
  "font-weight":[/^(?:normal|bold|400|700)$/u], "font-style":[/^(?:normal|italic)$/u],
  "text-decoration-line":[/^(?:none|underline|line-through)(?: (?:underline|line-through))?$/u],
  "text-decoration":[/^(?:none|underline|line-through)(?: (?:underline|line-through))?$/u],
  "text-align":[/^(?:left|center|right|justify)$/u] };

export function cleanAnnouncement(value, format) {
  const html = sanitizeHtml(format === "markdown" ? markdown.render(value) : value, {
    allowedTags:["p","br","div","strong","b","em","i","u","s","del","span","h1","h2","h3","ul","ol","li","blockquote","a","hr","pre","code","table","thead","tbody","tr","th","td"],
    allowedAttributes:{"*":["style"],a:["href","rel"]},
    allowedStyles:{"*":styles},
    allowedSchemes:["http","https","mailto"],
    allowProtocolRelative:false,
    transformTags:{ a:(_tag,attributes)=>({tagName:"a",attribs:{href:attributes.href,rel:"noopener noreferrer"}}) }
  });
  const plain = sanitizeHtml(html.replace(/<\/(?:p|div|h[1-3]|li|pre|tr)>|<br\s*\/?>/giu,"\n"),{
    allowedTags:[],allowedAttributes:{},textFilter:text => text
  }).replace(/&(?:amp|lt|gt|quot|#39);/gu,entity=>({"&amp;":"&","&lt;":"<","&gt;":">","&quot;":'"',"&#39;":"'"}[entity])).trim();
  return {html,plain};
}
