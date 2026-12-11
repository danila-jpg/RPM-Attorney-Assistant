const allowedPaths = new Set([
  "/",
  "/index.html",
  "/owner",
  "/admin",
  "/charters",
  "/training",
  "/project-rules",
  "/legislative-studio/reviews"
]);

export function normalizeAuthReturnPath(value, isOwner = false) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || /[\\\u0000-\u001f]/u.test(value)) {
    return null;
  }

  let url;
  try {
    url = new URL(value, "https://rpm.invalid");
  } catch {
    return null;
  }

  if (url.origin !== "https://rpm.invalid" || !allowedPaths.has(url.pathname) ||
      (url.pathname === "/owner" && !isOwner)) {
    return null;
  }

  return `${url.pathname}${url.search}${url.hash}`;
}
