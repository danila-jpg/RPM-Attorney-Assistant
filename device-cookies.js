/** Return every valid device token sent for the host. Browsers may send
 * duplicate cookie names when an older cookie used a narrower Path. */
export function adminDeviceCookie(userId) {
  return `rpm.admin-device.${userId}`;
}

export function deviceTokensFromRequest(req, adminId) {
  const cookieHeader = String(req.headers.cookie || "");
  const tokens = new Set();
  const scopedTokens = new Set();
  const scopedName = adminId == null ? null : adminDeviceCookie(adminId);
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    const token = part.slice(separator + 1).trim();
    if (!/^[a-f0-9]{64}$/.test(token)) continue;
    if (name === scopedName) scopedTokens.add(token);
    if (name === "rpm.device") tokens.add(token);
  }
  return [...new Set([...scopedTokens, ...tokens])];
}
