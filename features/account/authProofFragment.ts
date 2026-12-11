export function takeAuthProofFragment(stripQuery = false): string | null | undefined {
  const { hash, pathname, search } = window.location;
  if (hash || (stripQuery && search)) {
    window.history.replaceState(window.history.state, "", pathname + (stripQuery ? "" : search));
  }
  if (!hash) return undefined;
  return /^#t=([A-Za-z0-9_-]{43})$/.exec(hash)?.[1] ?? null;
}

export function observeAuthProofFragment(onProof: (token: string | null) => void, stripQuery = false) {
  const read = () => {
    const token = takeAuthProofFragment(stripQuery);
    if (token !== undefined) onProof(token);
  };
  read();
  return watchAuthProofNavigation(read);
}

export function watchAuthProofNavigation(read: () => void) {
  const pathname = window.location.pathname;
  const onNavigation = () => {
    if (window.location.pathname === pathname) read();
  };
  // Capture the fragment before the framework's navigation handlers restore history state.
  window.addEventListener("popstate", onNavigation, true);
  window.addEventListener("hashchange", onNavigation, true);
  return () => {
    window.removeEventListener("popstate", onNavigation, true);
    window.removeEventListener("hashchange", onNavigation, true);
  };
}
