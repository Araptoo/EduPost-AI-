import { SecurityPinStatus } from "../types";

export async function fetchPinStatus(userId: string): Promise<SecurityPinStatus> {
  if (!userId) {
    return { configured: false, enabled: false, requireForDelete: true, requireForCriticalSettings: true };
  }
  try {
    const res = await fetch(`/api/security/pin-status?userId=${encodeURIComponent(userId)}`);
    if (!res.ok) throw new Error("Failed to load PIN status");
    return await res.json();
  } catch {
    return { configured: false, enabled: false, requireForDelete: true, requireForCriticalSettings: true };
  }
}

export async function setupOrChangePinApi(params: {
  userId: string;
  pin: string;
  currentPin?: string;
  requireForDelete?: boolean;
  requireForCriticalSettings?: boolean;
}): Promise<{ ok: boolean; status?: SecurityPinStatus; error?: string }> {
  const res = await fetch("/api/security/pin-setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error || "Failed to save Security PIN." };
  return { ok: true, status: data.status };
}

export async function verifyPinApi(userId: string, pin: string): Promise<{ verified: boolean; error?: string }> {
  const res = await fetch("/api/security/pin-verify", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, pin }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { verified: false, error: data.error || "Incorrect PIN." };
  return { verified: Boolean(data.verified), error: data.error };
}

export async function updatePinPolicyApi(params: {
  userId: string;
  currentPin: string;
  enabled?: boolean;
  requireForDelete?: boolean;
  requireForCriticalSettings?: boolean;
}): Promise<{ ok: boolean; status?: SecurityPinStatus; error?: string }> {
  const res = await fetch("/api/security/pin-policy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error || "Failed to update PIN settings." };
  return { ok: true, status: data.status };
}

export async function removePinApi(
  userId: string,
  currentPin: string
): Promise<{ ok: boolean; status?: SecurityPinStatus; error?: string }> {
  const res = await fetch("/api/security/pin-remove", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, currentPin }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: data.error || "Failed to remove PIN." };
  return { ok: true, status: data.status };
}
