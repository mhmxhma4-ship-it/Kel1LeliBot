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

export class MT5TerminalOwnershipConflict extends Error {
  constructor() {
    super("Ky terminal MT5 eshte i regjistruar tashme me nje kod tjeter aksesi. Per siguri, terminali ekzistues nuk u mbishkrua dhe nuk u shkeput.");
    this.name = "MT5TerminalOwnershipConflict";
  }
}

export async function saveMT5Connection(connection: MT5Connection): Promise<void> {
  // terminal_id is globally unique by design: one MetaRPC terminal must never
  // be reassigned to another access code, otherwise users could share control
  // of the same MT5 account/terminal.
  const existingResponse = await request(
    `mt5_connections?terminal_id=eq.${encodeURIComponent(connection.terminal_id)}&select=access_code_id&limit=1`
  );
  const existing = await existingResponse.json() as Array<{ access_code_id: string }>;
  if (existing[0] && existing[0].access_code_id !== connection.access_code_id) {
    throw new MT5TerminalOwnershipConflict();
  }

  try {
    await request("mt5_connections?on_conflict=access_code_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify({
        ...connection,
        updated_at: new Date().toISOString(),
      }),
    });
  } catch (saveError) {
    // Close the race where another request claims this terminal between the
    // ownership check above and the insert/upsert.
    const check = await request(
      `mt5_connections?terminal_id=eq.${encodeURIComponent(connection.terminal_id)}&select=access_code_id&limit=1`
    ).catch(() => null);
    const rows = check
      ? await check.json().catch(() => []) as Array<{ access_code_id: string }>
      : [];
    if (rows[0] && rows[0].access_code_id !== connection.access_code_id) {
      throw new MT5TerminalOwnershipConflict();
    }
    throw saveError;
  }
}

export async function deleteMT5Connection(accessCodeId: string): Promise<void> {
  await request(`mt5_connections?access_code_id=eq.${encodeURIComponent(accessCodeId)}`, {
    method: "DELETE",
    headers: { Prefer: "return=minimal" },
  });
}
