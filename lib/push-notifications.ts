import webpush from "web-push";

type Signal = "BUY" | "SELL" | "WAIT";

type SignalNotification = {
  signal: Signal;
  price: number | null;
  confidence: number;
  timestamp: string;
};

function getConfig() {
  const url = process.env.SUPABASE_URL?.replace(/\\/$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;

  if (!url || !key || !publicKey || !privateKey || !subject) {
    throw new Error("Push/Supabase environment variables are incomplete.");
  }

  return { url, key, publicKey, privateKey, subject };
}

async function supabaseRequest(url: string, key: string, path: string, init?: RequestInit) {
  return fetch(`${url}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });
}

export async function notifyOnSignalTransition(data: SignalNotification): Promise<void> {
  const { url, key, publicKey, privateKey, subject } = getConfig();

  const stateResponse = await fetch(`${url}/rest/v1/rpc/claim_push_signal_transition`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ p_signal: data.signal }),
    cache: "no-store",
  });

  if (!stateResponse.ok) {
    throw new Error(`Could not update push signal state: ${await stateResponse.text()}`);
  }

  const changed = await stateResponse.json();
  if (changed !== true || data.signal === "WAIT") return;

  const subscriptionsResponse = await supabaseRequest(
    url,
    key,
    "push_subscriptions?select=endpoint,subscription"
  );

  if (!subscriptionsResponse.ok) {
    throw new Error(`Could not load push subscriptions: ${await subscriptionsResponse.text()}`);
  }

  const rows = await subscriptionsResponse.json() as Array<{
    endpoint: string;
    subscription: webpush.PushSubscription;
  }>;

  if (!rows.length) return;

  webpush.setVapidDetails(subject, publicKey, privateKey);

  const direction = data.signal === "BUY" ? "BUY" : "SELL";
  const price = data.price == null ? "N/A" : data.price.toFixed(2);
  const payload = JSON.stringify({
    title: direction === "BUY" ? "🟢 XAUUSD BUY SIGNAL" : "🔴 XAUUSD SELL SIGNAL",
    body: `Cmimi: $${price} | Confidence: ${data.confidence}%`,
    tag: `xauusd-signal-${direction.toLowerCase()}`,
    url: "/",
  });

  await Promise.all(rows.map(async (row) => {
    try {
      await webpush.sendNotification(row.subscription, payload, { TTL: 300 });
    } catch (error) {
      const statusCode = (error as { statusCode?: number })?.statusCode;
      if (statusCode === 404 || statusCode === 410) {
        await supabaseRequest(
          url,
          key,
          `push_subscriptions?endpoint=eq.${encodeURIComponent(row.endpoint)}`,
          { method: "DELETE" }
        ).catch(() => undefined);
        return;
      }
      console.error("Push delivery failed:", statusCode ?? error);
    }
  }));
}
