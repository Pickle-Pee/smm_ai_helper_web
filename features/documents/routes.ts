export function documentHref(projectId: string, documentId?: string) {
  const params = new URLSearchParams({ project: projectId });
  if (documentId) params.set("doc", documentId);
  return "/documents?" + params.toString();
}
