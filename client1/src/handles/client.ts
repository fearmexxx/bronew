import type { HandleClaim, HandleNetwork, HandleRecord } from "./handle";

const API_BASE = ((import.meta as any).env?.VITE_HANDLES_API as string | undefined) ?? "";

type Fetch = typeof fetch;

const get = async (query: URLSearchParams, fetcher: Fetch): Promise<HandleRecord | null> => {
  const response = await fetcher(`${API_BASE}/api/handles?${query}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Handle lookup failed (${response.status}).`);
  return (await response.json()) as HandleRecord;
};

export const fetchHandle = (network: HandleNetwork, handle: string, fetcher: Fetch = fetch) =>
  get(new URLSearchParams({ network, handle }), fetcher);

export const fetchHandleForAddress = (network: HandleNetwork, address: string, fetcher: Fetch = fetch) =>
  get(new URLSearchParams({ network, address }), fetcher);

export const submitHandleClaim = async (claim: HandleClaim, fetcher: Fetch = fetch): Promise<HandleRecord> => {
  const response = await fetcher(`${API_BASE}/api/handles`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(claim),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error || `Couldn't save the handle (${response.status}).`);
  return body as HandleRecord;
};
