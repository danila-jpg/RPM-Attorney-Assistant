export const byId = id => document.getElementById(id);

export function printDocument(item) {
  const output = window.open("", "_blank");
  if (!output) return;
  output.opener = null;
  output.document.title = item.title;
  const heading = output.document.createElement("h1");
  heading.textContent = item.title;
  const body = output.document.createElement("pre");
  body.style.whiteSpace = "pre-wrap";
  body.textContent = item.body;
  output.document.body.append(heading, body);
  output.focus();
  output.print();
}

export function element(tag, text, attrs = {}) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

export async function request(url, method = "GET", body, timeout = 12000) {
  const signal = AbortSignal.timeout(timeout);
  let response, data;
  try {
    response = await fetch(url, {
      signal, method, headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    window.rpmRedirectExpiredSession?.(response);
    if (response.headers.get("content-type")?.includes("application/json")) data = await response.json();
  } catch (error) {
    if (error.name === "TimeoutError") throw new Error("Сервер не ответил вовремя. Повторите запрос.");
    throw new Error("Не удалось связаться с сервером. Повторите запрос.");
  }
  if (!response.ok || !data) throw new Error(data?.error || data?.message || "Запрос завершился ошибкой.");
  return data;
}

export function sourceLink(documentId, anchor) {
  if (/^ooc-[a-f0-9]{64}$/u.test(documentId || "")) {
    return `/project-rules?revision=${documentId.slice(4)}${anchor ? "#" + encodeURIComponent(anchor) : ""}`;
  }
  return `/charters?doc=${encodeURIComponent(documentId)}${anchor ? "#" + encodeURIComponent(anchor) : ""}`;
}
