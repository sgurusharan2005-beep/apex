// onscreen-otp: phone sign-in without an SMS provider.
//
//   POST { action: "send",   phone: "+919876543210" } -> { code, expires_in }
//   POST { action: "verify", phone, code }            -> { access_token, refresh_token }
//
// "send" issues a fresh 6-digit code for ANY valid Indian mobile number and
// returns it so the app can show it on screen. "verify" checks the code,
// creates the user on first sign-in (or reuses the existing one) and returns
// a real Supabase session, so all data syncs through the cloud database.
//
// NOTE: because the code is returned to the caller, this proves nothing about
// owning the number. It is meant for demos/testing until an SMS provider is
// configured. Turn it off by setting the secret ONSCREEN_OTP_ENABLED=false.
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const ENABLED = (Deno.env.get("ONSCREEN_OTP_ENABLED") ?? "true") !== "false";

const CODE_TTL_SECONDS = 300;
const RESEND_AFTER_SECONDS = 20;
const MAX_ATTEMPTS = 5;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

/** "+91 98765-43210" / "9876543210" -> "919876543210" (Indian mobiles only) */
function normalizePhone(input: unknown): string | null {
  const digits = String(input ?? "").replace(/\D/g, "");
  const local = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits;
  return /^[6-9]\d{9}$/.test(local) ? `91${local}` : null;
}

function randomCode(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return n.toString().padStart(6, "0");
}

/** Per-user password derived from the service key; never leaves the server. */
async function passwordFor(phone: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SERVICE_KEY),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`onscreen-otp:${phone}`));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function findUserIdByPhone(phone: string): Promise<string | null> {
  const { data: prof } = await admin.from("profiles").select("id").eq("phone", phone).maybeSingle();
  if (prof?.id) return prof.id;
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error || !data?.users?.length) break;
    const hit = data.users.find((u) => (u.phone ?? "").replace(/\D/g, "") === phone);
    if (hit) return hit.id;
    if (data.users.length < 200) break;
  }
  return null;
}

async function ensureUser(phone: string, password: string): Promise<void> {
  const { error } = await admin.auth.admin.createUser({ phone: `+${phone}`, password, phone_confirm: true });
  if (!error) return;
  const id = await findUserIdByPhone(phone);
  if (!id) throw new Error(`Could not create or find account: ${error.message}`);
  const { error: upd } = await admin.auth.admin.updateUserById(id, { password, phone_confirm: true });
  if (upd) throw new Error(`Could not prepare account: ${upd.message}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!ENABLED) return json({ error: "On-screen codes are turned off." }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON body." }, 400); }

  const phone = normalizePhone(body.phone);
  if (!phone) return json({ error: "Please enter a valid 10-digit Indian mobile number." }, 400);

  try {
    if (body.action === "send") {
      const { data: existing } = await admin.from("login_codes").select("created_at").eq("phone", phone).maybeSingle();
      if (existing && Date.now() - new Date(existing.created_at).getTime() < RESEND_AFTER_SECONDS * 1000) {
        return json({ error: `Please wait ${RESEND_AFTER_SECONDS} seconds before requesting a new code.` }, 429);
      }
      const code = randomCode();
      const { error } = await admin.from("login_codes").upsert({
        phone, code, attempts: 0,
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + CODE_TTL_SECONDS * 1000).toISOString(),
      });
      if (error) throw error;
      return json({ code, expires_in: CODE_TTL_SECONDS });
    }

    if (body.action === "verify") {
      const code = String(body.code ?? "").replace(/\D/g, "");
      const { data: row } = await admin.from("login_codes").select("*").eq("phone", phone).maybeSingle();
      if (!row) return json({ error: "No code requested for this number. Tap Resend." }, 400);
      if (new Date(row.expires_at).getTime() < Date.now()) {
        await admin.from("login_codes").delete().eq("phone", phone);
        return json({ error: "This code has expired. Tap Resend for a new one." }, 400);
      }
      if (row.attempts >= MAX_ATTEMPTS) return json({ error: "Too many wrong attempts. Tap Resend for a new code." }, 429);
      if (code !== row.code) {
        await admin.from("login_codes").update({ attempts: row.attempts + 1 }).eq("phone", phone);
        return json({ error: "Incorrect code. Please try again." }, 400);
      }
      await admin.from("login_codes").delete().eq("phone", phone);

      const password = await passwordFor(phone);
      await ensureUser(phone, password);

      const anon = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
      const { data, error } = await anon.auth.signInWithPassword({ phone: `+${phone}`, password });
      if (error || !data.session) throw new Error(error?.message || "Sign-in failed.");
      return json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (e) {
    console.error("[onscreen-otp]", e);
    return json({ error: (e as Error).message || "Something went wrong." }, 500);
  }
});
