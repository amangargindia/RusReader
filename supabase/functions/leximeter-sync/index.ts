// LexiMeter cloud sync (replaces the GitHub Gists).
// Stores two JSON documents in public.leximeter_docs: "data" (words, rules, daily state) and "prompt",
// and the story history in public.leximeter_stories / leximeter_story_words.
//
// Auth: the caller sends the GitHub token that already ships in the app's encrypted key vault
// (header x-lexi-token). It is checked against GitHub's /user endpoint and must belong to
// ALLOWED_GITHUB_LOGIN. No new secret is needed on the devices.
//
//   GET  ?doc=data|prompt|reader|kobox|klog -> { content, updatedAt }   (content null if not written yet)
//        &since=<updatedAt>              -> { unchanged: true, updatedAt } when the doc has not changed (no download)
//   POST { doc: "refill" }              -> { ok, status, message, using }  asks GitHub to run the story job now.
//        Uses the GITHUB_DISPATCH_TOKEN secret (a token allowed to run Actions on the repo) when it is set,
//        else the caller's own token. Always HTTP 200; ok/status tell whether GitHub accepted it.
//   POST { doc, content, baseUpdatedAt } -> { updatedAt }  or 409 { conflict: true } if another device wrote first
//   POST { doc: "story", content }       -> { id }   saves one story + its word links (leximeter_stories, leximeter_story_words)
//   GET  ?doc=stories                    -> { content: [stories, newest first] }
//   POST { doc: "events", content: [...] } -> { saved }  word events (leximeter_word_events); malformed rows are skipped,
//                                          ids already stored are ignored, so retries are safe
//   GET  ?doc=events                     -> { content: [events, oldest first] }
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_LOGIN = (Deno.env.get("ALLOWED_GITHUB_LOGIN") || "amangargindia").toLowerCase();
// "reader": the story buffer for the reader page (stories ready to read, finished ones, lemma corrections)
// "kobox": the Kindle plugin's outbox (word status events, applied by the website / story job: sync.js applyKindleBox)
// "klog": the Kindle plugin's last sent log (RusReader → Updates and help → Send log)
const DOCS = ["data", "prompt", "reader", "kobox", "klog"];
const REPO = Deno.env.get("GITHUB_REPO") || "amangargindia/RusReader";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "x-lexi-token, content-type, authorization, apikey, x-client-info",
  "Access-Control-Max-Age": "86400",
};

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

// token hash -> expiry (ms). Avoids calling GitHub on every request.
const verified = new Map<string, number>();
// token hash -> the token's scopes as GitHub reported them (only names, for error messages)
const scopes = new Map<string, string>();

const EVENT_TYPES = ["status", "review", "milestone", "add"];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function str(v: unknown, max: number): string | null {
  if (v === undefined || v === null || v === "") return null;
  return String(v).slice(0, max);
}

function int(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(-1e9, Math.min(1e9, Math.round(n))) : null;
}

// App event → table row, or null if it is unusable (it is then skipped, not stored half-broken)
function eventRow(e: Record<string, unknown>) {
  if (!e || typeof e !== "object") return null;
  const id = str(e.id, 120), wordId = str(e.wordId, 80), type = String(e.type || "");
  const at = Date.parse(String(e.at || ""));
  const day = String(e.day || "");
  if (!id || !wordId || !EVENT_TYPES.includes(type) || !Number.isFinite(at) || !DAY_RE.test(day)) return null;
  const ease = Number(e.ease);
  const extra: Record<string, unknown> = {};
  if (e.practice) extra.practice = 1;
  if (e.detail && typeof e.detail === "object") Object.assign(extra, e.detail);
  return {
    client_id: id,
    at: new Date(at).toISOString(),
    day,
    device_id: str(e.device, 40),
    word_id: wordId,
    word: str(e.word, 120) || "",
    type,
    via: str(e.via, 20),
    from_status: str(e.from, 20),
    to_status: str(e.to, 20),
    grade: str(e.grade, 20),
    outcome: str(e.outcome, 40),
    interval_before: int(e.intervalBefore),
    interval_after: int(e.interval),
    ease: Number.isFinite(ease) && ease > 0 && ease < 100 ? Math.round(ease * 100) / 100 : null,
    lapses: int(e.lapses),
    reps: int(e.reps),
    milestone: str(e.milestone, 40),
    detail: Object.keys(extra).length ? extra : null,
  };
}

// PostgREST returns at most 1,000 rows per request: read in pages
async function readAll(table: string, order: string, ascending: boolean, max: number) {
  const out: unknown[] = [];
  for (let from = 0; from < max; from += 1000) {
    const { data, error } = await db.from(table).select("*").order(order, { ascending }).range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

async function sha256(s: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function checkToken(token: string): Promise<string | null> {
  if (!token || token.length < 20 || token.length > 400) return "Missing or malformed sync token";
  const key = await sha256(token);
  const exp = verified.get(key);
  if (exp && exp > Date.now()) return null;
  const res = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "leximeter-sync",
    },
  });
  if (res.status === 401) return "GitHub token rejected (expired or revoked)";
  if (!res.ok) return `Could not verify token with GitHub (HTTP ${res.status})`;
  scopes.set(key, res.headers.get("x-oauth-scopes") || "(fine-grained or none listed)");
  const user = await res.json();
  if (String(user.login || "").toLowerCase() !== ALLOWED_LOGIN) return "This token does not belong to the app owner";
  verified.set(key, Date.now() + 30 * 60 * 1000);
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const authErr = await checkToken(req.headers.get("x-lexi-token") || "");
    if (authErr) return json({ error: authErr }, 401);

    if (req.method === "GET") {
      const doc = new URL(req.url).searchParams.get("doc") || "data";
      if (doc === "stories") {
        return json({ content: await readAll("leximeter_stories", "created_at", false, 20000) });
      }
      if (doc === "events") {
        return json({ content: await readAll("leximeter_word_events", "at", true, 500000) });
      }
      if (!DOCS.includes(doc)) return json({ error: "Unknown doc" }, 400);
      const since = new URL(req.url).searchParams.get("since");
      if (since) {
        const head = await db.from("leximeter_docs").select("updated_at").eq("id", doc).maybeSingle();
        if (head.error) throw head.error;
        if (head.data && (head.data.updated_at === since || Date.parse(head.data.updated_at) === Date.parse(since))) {
          return json({ unchanged: true, updatedAt: head.data.updated_at });
        }
      }
      const { data, error } = await db.from("leximeter_docs").select("content, updated_at").eq("id", doc).maybeSingle();
      if (error) throw error;
      return json({ content: data ? data.content : null, updatedAt: data ? data.updated_at : null });
    }

    if (req.method === "POST") {
      const body = await req.json();
      const doc = String(body.doc || "");
      if (doc === "events") {
        if (!Array.isArray(body.content)) return json({ error: "Missing events" }, 400);
        if (body.content.length > 1000) return json({ error: "Too many events in one request" }, 400);
        const seen = new Set<string>();
        const rows = body.content.map(eventRow).filter((r: { client_id: string } | null) => {
          if (!r || seen.has(r.client_id)) return false;
          seen.add(r.client_id);
          return true;
        });
        if (rows.length) {
          const { error } = await db.from("leximeter_word_events").upsert(rows, { onConflict: "client_id", ignoreDuplicates: true });
          if (error) throw error;
        }
        return json({ saved: rows.length, skipped: body.content.length - rows.length });
      }
      if (doc === "refill") {
        const serverToken = Deno.env.get("GITHUB_DISPATCH_TOKEN") || "";
        const caller = req.headers.get("x-lexi-token") || "";
        const res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/daily_kindle.yml/dispatches`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${serverToken || caller}`,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json",
            "User-Agent": "leximeter-sync",
          },
          body: JSON.stringify({ ref: "main", inputs: { refill: "true" } }),
        });
        const text = res.status === 204 ? "" : await res.text();
        let message = "";
        try { message = JSON.parse(text).message || ""; } catch (_) { message = text.slice(0, 300); }
        return json({
          ok: res.status === 204,
          status: res.status,
          message,
          using: serverToken ? "server" : "device",
          deviceScopes: serverToken ? undefined : scopes.get(await sha256(caller)) || "",
        });
      }
      if (doc === "story") {
        const c = body.content;
        if (!c || typeof c !== "object" || !c.clientId || !c.storyMarkdown) return json({ error: "Missing story" }, 400);
        const { data, error } = await db.rpc("leximeter_save_story", { p: c });
        if (error) throw error;
        return json({ id: data });
      }
      if (!DOCS.includes(doc)) return json({ error: "Unknown doc" }, 400);
      if (!body.content || typeof body.content !== "object") return json({ error: "Missing content" }, 400);
      const { data, error } = await db.rpc("leximeter_put", {
        p_id: doc,
        p_content: body.content,
        p_base: body.baseUpdatedAt || null,
      });
      if (error) throw error;
      if (!data) return json({ conflict: true, error: "Another device saved first; sync again" }, 409);
      return json({ updatedAt: data });
    }
    return json({ error: "Method not allowed" }, 405);
  } catch (err) {
    return json({ error: (err as Error).message || String(err) }, 500);
  }
});
