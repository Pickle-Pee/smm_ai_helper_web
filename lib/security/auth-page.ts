export function isAuthPage(pathname: string): boolean {
  return /^\/(?:login|register|verify-email|forgot-password|reset-password|auth\/telegram|link|attach-email(?:\/.*)?)\/?$/.test(pathname);
}
