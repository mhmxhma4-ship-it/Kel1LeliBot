const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function config() {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("Mungojne variablat e Supabase ne server.");
  }
  return {
    url: SUPABASE_URL.replace(/\/+$/, ""),
    key: SUPABASE_SERVICE_ROLE_KEY,
  };
}

async function request(path: string, init: RequestInit = {}) {
  const { url, key } = config();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Gabim ne ruajtjen e lidhjes MT5 ne databaze (${response.status}). ${detail.slice(0, 180)}`);
  }
  return response;
}

export type MT5Connection = {
  access_code_id: string;
  terminal_id: string;
  mt5_login: string;
  mt5_server: string;
  connected_at: string;
};

export async function getMT5Connection(accessCodeId: string): Promise<MT5Connection | null> {
  const response = await request(
    `mt5_connections?access_code_id=eq.${encodeURIComponent(accessCodeId)}&select=access_code_id,terminal_id,mt5_login,mt5_server,connected_at&limit=1`
  );
  const rows = await response.json() as MT5Connection[];
  return rows[0] ?? null;
}

export async function saveMT5Connection(connection: MT5Connection): Promise<void> {
  await request("mt5_connections?on_conflict=access_code_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      ...connection,
      updated_at: new Date().toISOString(),
    }),
  });
}

export async function deleteMT5Connection(accessCodeId: string): Promise<void> {
  await request(`mt5_connections?access_code_id=eq.${encodeURIComponent(accessCodeId)}`, {
    method: "DELETE",
    headers: { Prefer: "return=minimal" },
  });
}
