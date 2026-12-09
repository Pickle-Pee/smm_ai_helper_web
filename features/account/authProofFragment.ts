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
  window.addEventListener("hashchange", read);
  return () => window.removeEventListener("hashchange", read);
}
