// LexiMeter cloud sync (replaces the GitHub Gists).
// Stores two JSON documents in public.leximeter_docs: "data" (words, rules, daily state) and "prompt",
// and the story history in public.leximeter_stories / leximeter_story_words.
//
// Auth: the caller sends the GitHub token that already ships in the app's encrypted key vault
// (header x-lexi-token). It is checked against GitHub's /user endpoint and must belong to
// ALLOWED_GITHUB_LOGIN. No new secret is needed on the devices.
//
//   GET  ?doc=data|prompt            -> { content, updatedAt }   (content null if not written yet)
//   POST { doc, content, baseUpdatedAt } -> { updatedAt }  or 409 { conflict: true } if another device wrote first
//   POST { doc: "story", content }       -> { id }   saves one story + its word links (leximeter_stories, leximeter_story_words)
//   GET  ?doc=stories                    -> { content: [stories, newest first] }
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_LOGIN = (Deno.env.get("ALLOWED_GITHUB_LOGIN") || "amangargindia").toLowerCase();
const DOCS = ["data", "prompt"];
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
        const { data, error } = await db.from("leximeter_stories").select("*").order("created_at", { ascending: false }).limit(5000);
        if (error) throw error;
        return json({ content: data || [] });
      }
      if (!DOCS.includes(doc)) return json({ error: "Unknown doc" }, 400);
      const { data, error } = await db.from("leximeter_docs").select("content, updated_at").eq("id", doc).maybeSingle();
      if (error) throw error;
      return json({ content: data ? data.content : null, updatedAt: data ? data.updated_at : null });
    }

    if (req.method === "POST") {
      const body = await req.json();
      const doc = String(body.doc || "");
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
