/** Return every valid device token sent for the host. Browsers may send
 * duplicate cookie names when an older cookie used a narrower Path. */
export function deviceTokensFromRequest(req) {
  const cookieHeader = String(req.headers.cookie || "");
  const tokens = new Set();
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== "rpm.device") continue;
    const token = part.slice(separator + 1).trim();
    if (/^[a-f0-9]{64}$/.test(token)) tokens.add(token);
  }
  return [...tokens];
}
