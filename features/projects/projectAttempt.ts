import type { ProjectCreate } from "@/lib/api/v2/types";

export type ProjectAttempt = { key: string; body: ProjectCreate };

function prefix(userId: number) {
  return "brenvio:create-project:" + userId + ":";
}

// Each tab owns its intent. Neither a project name nor a matching payload identifies a retry.
export function readProjectAttempt(userId: number, orgId: string): ProjectAttempt | null {
  try {
    const raw = sessionStorage.getItem(prefix(userId) + orgId);
    if (!raw) return null;
    const { key, body } = JSON.parse(raw);
    if (typeof key !== "string" || !/^[a-f0-9-]{36}$/i.test(key) ||
      typeof body.name !== "string" || !body.name.trim() ||
      !["draft", "active"].includes(body.status)) return null;
    const { product_description, audience, goals } = body.brand ?? {};
    if ([product_description, audience].some(field => field !== undefined && typeof field !== "string") ||
      (goals !== undefined && (!Array.isArray(goals) || goals.length !== 1 || typeof goals[0] !== "string"))) return null;
    return { key, body: { name: body.name, status: body.status,
      ...(body.brand ? { brand: { product_description, audience, goals } } : {}) } };
  } catch {
    return null;
  }
}

export function storeProjectAttempt(userId: number, orgId: string, attempt: ProjectAttempt | null) {
  try {
    const key = prefix(userId) + orgId;
    if (attempt) sessionStorage.setItem(key, JSON.stringify(attempt));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function clearProjectAttempts(userId: number) {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(prefix(userId))) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage may be disabled.
  }
}
