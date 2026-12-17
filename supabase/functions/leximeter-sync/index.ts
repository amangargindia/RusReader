// LexiMeter cloud sync (replaces the GitHub Gists).
// Stores two JSON documents in public.leximeter_docs: "data" (words, rules, daily state) and "prompt",
// and the story history in public.leximeter_stories / leximeter_story_words.
//
// Auth: the caller sends the GitHub token that already ships in the app's encrypted key vault
// (header x-lexi-token). It is checked against GitHub's /user endpoint and must belong to
// ALLOWED_GITHUB_LOGIN. No new secret is needed on the devices.
//
//   GET  ?doc=data|prompt|reader|kobox|klog|stack -> { content, updatedAt }   (content null if not written yet)
//        &since=<updatedAt>              -> { unchanged: true, updatedAt } when the doc has not changed (no download)
//   POST { doc: "refill" }              -> { ok, status, message, using }  asks GitHub to run the story job now.
//        Uses the GITHUB_DISPATCH_TOKEN secret (a token allowed to run Actions on the repo) when it is set,
//        else the caller's own token. Always HTTP 200; ok/status tell whether GitHub accepted it.
//        If a story job is already queued or running, nothing new is started ({ ok: true, running: true }).
//   GET  ?doc=jobstatus&after=<ISO>     -> { found, status, conclusion, step, done, total, story, createdAt, startedAt }
//        the story job running now (or the newest one started after "after"), for progress on the Kindle
//        + progress: { stage, story, of, attempt, attempts, log, ageSeconds, ended } when the job itself reports
//          (it saves its stage every 8 s with POST { doc: "jobprogress", content } while it works)
//   POST { doc: "tick" } + x-cron-secret -> called every 20 minutes by pg_cron (migration 20261212000000):
//        starts the story job if fewer stories are ready than "Stories kept ready" or the daily Kindle story is
//        due, or the Kindle's outbox has changes your word list has not taken yet (the job applies them first),
//        and no job is running. GitHub's own schedule runs only every 6-14 hours, so this is the real clock.
//   POST { doc, content, baseUpdatedAt } -> { updatedAt }  or 409 { conflict: true } if another device wrote first
//   POST { doc: "story", content }       -> { id }   saves one story + its word links (leximeter_stories, leximeter_story_words)
//   GET  ?doc=stories                    -> { content: [stories, newest first] }
//   POST { doc: "events", content: [...] } -> { saved }  word events (leximeter_word_events); malformed rows are skipped,
//                                          ids already stored are ignored, so retries are safe
//   GET  ?doc=events                     -> { content: [events, oldest first] }
//   GET  ?stats=summary|daily|words|stories|events&key=<stats key> -> text/csv, read-only, for the Google Sheet
//        (IMPORTDATA can send no headers, so the key goes in the URL). The key is made by migration
//        20261212100000, kept in Supabase Vault and read with leximeter_stats_key(); it opens nothing else.
import { createClient } from "npm:@supabase/supabase-js@2";

const ALLOWED_LOGIN = (Deno.env.get("ALLOWED_GITHUB_LOGIN") || "amangargindia").toLowerCase();
// "reader": the story buffer for the reader page (stories ready to read, finished ones, lemma corrections)
// "kobox": the Kindle plugin's outbox (word status events, applied by the website / story job: sync.js applyKindleBox)
// "klog": the Kindle plugin's last sent log (RusReader → Updates and help → Send log)
// "stack": KindleStack notes and flashcards shared by the Kindle plugin and the owner's Android app
//          (format: docs/kindlestack-sync.md; merged by the clients, this function only stores it with compare-and-set)
const DOCS = ["data", "prompt", "reader", "kobox", "klog", "stack"];
const REPO = Deno.env.get("GITHUB_REPO") || "amangargindia/RusReader";
const WORKFLOW = `https://api.github.com/repos/${REPO}/actions/workflows/daily_kindle.yml`;
const ACTIVE = ["queued", "in_progress", "waiting", "pending", "requested"];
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

function gh(token: string) {
  return { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "leximeter-sync", "Content-Type": "application/json" };
}

type Run = { id: number; status: string; conclusion: string | null; created_at: string; run_started_at?: string; updated_at: string; event: string };

// The story job's newest runs (newest first), or null if GitHub refused
async function recentRuns(token: string): Promise<Run[] | null> {
  const res = await fetch(`${WORKFLOW}/runs?per_page=5`, { headers: gh(token) });
  if (!res.ok) return null;
  const body = await res.json();
  return Array.isArray(body.workflow_runs) ? body.workflow_runs : [];
}

// Starts the story job. refill = true skips the daily Kindle step (the job then only makes reader stories).
async function dispatch(token: string, refill: boolean) {
  const res = await fetch(`${WORKFLOW}/dispatches`, {
    method: "POST",
    headers: gh(token),
    body: JSON.stringify({ ref: "main", inputs: { refill: refill ? "true" : "false" } }),
  });
  const text = res.status === 204 ? "" : await res.text();
  let message = "";
  try { message = JSON.parse(text).message || ""; } catch (_) { message = text.slice(0, 300); }
  return { ok: res.status === 204, status: res.status, message };
}

// "Now" in a time zone: { date: "YYYY-MM-DD", min: minutes since midnight }
function zonedNow(timeZone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date());
    const g = (t: string) => parts.find((p) => p.type === t)?.value || "00";
    return { date: `${g("year")}-${g("month")}-${g("day")}`, min: parseInt(g("hour"), 10) * 60 + parseInt(g("minute"), 10) };
  } catch (_) {
    return null;
  }
}

async function tick() {
  const token = Deno.env.get("GITHUB_DISPATCH_TOKEN") || "";
  if (!token) return { ok: false, action: "none", reason: "GITHUB_DISPATCH_TOKEN is not set" };
  const data = await db.from("leximeter_docs").select("rules:content->rules, daily:content->daily, applied:content->kindleApplied").eq("id", "data").maybeSingle();
  if (data.error) throw data.error;
  const reader = await db.from("leximeter_docs").select("stories:content->stories, done:content->done").eq("id", "reader").maybeSingle();
  if (reader.error) throw reader.error;
  const rules = (data.data?.rules || {}) as Record<string, unknown>;
  const daily = (data.data?.daily || {}) as Record<string, unknown>;
  const stories = Array.isArray(reader.data?.stories) ? reader.data!.stories as { id?: string }[] : [];
  const done = (reader.data?.done && typeof reader.data.done === "object" ? reader.data.done : {}) as Record<string, unknown>;
  // The Kindle's outbox: changes not yet in your word list (only the story job or the website applies them), and
  // stories finished on the Kindle (not in "done" until applied)
  const box = await db.from("leximeter_docs").select("ev:content->ev").eq("id", "kobox").maybeSingle();
  if (box.error) throw box.error;
  const applied = (data.data?.applied && typeof data.data.applied === "object" ? data.data.applied : {}) as Record<string, unknown>;
  const boxEv = (Array.isArray(box.data?.ev) ? box.data!.ev : []) as { id?: string; k?: string; sid?: string }[];
  const kindlePending = boxEv.filter((e) => e && e.id && !applied[e.id]).length;
  const kindleDone = new Set(boxEv.filter((e) => e && e.k === "d" && e.sid).map((e) => e.sid as string));
  const unread = stories.filter((s) => s && s.id && !done[s.id] && !kindleDone.has(s.id)).length;
  const buffer = Math.max(1, Math.min(10, parseInt(String(rules.readerBuffer ?? 4), 10) || 4));
  let dailyDue = false;
  if (rules.dailyEnabled) {
    const now = zonedNow(String(rules.timeZone || "UTC"));
    const [h, m] = String(rules.dailyTime || "07:30").split(":").map((x) => parseInt(x, 10) || 0);
    dailyDue = !!now && String(daily.lastDate || "") !== now.date && now.min >= h * 60 + m;
  }
  const info = { unread, buffer, dailyDue, kindlePending };
  if (unread >= buffer && !dailyDue && !kindlePending) return { ok: true, action: "none", ...info };
  const runs = await recentRuns(token);
  if (runs === null) return { ok: false, action: "none", reason: "GitHub refused to list the story job's runs", ...info };
  if (runs.some((r) => ACTIVE.includes(r.status))) return { ok: true, action: "running", ...info };
  const d = await dispatch(token, !dailyDue);
  return { ok: d.ok, action: d.ok ? "started" : "failed", github: d.status, message: d.message, ...info };
}

// ---- Read-only stats as CSV (for the Google Sheet's IMPORTDATA) ----------------------------------
// Must match ACTIVITY_KEYS in src/js/progress.js (per-device daily counters, one array per day)
const ACTIVITY_KEYS = ["reviews", "again", "learned", "started", "sorted", "stories", "storyWords", "delivered", "offList", "added"];
const STATS = ["summary", "daily", "words", "stories", "events"];

function csvCell(v: unknown): string {
  if (v === undefined || v === null) return "";
  let s = typeof v === "number" ? (Number.isFinite(v) ? String(v) : "") : String(v);
  s = s.replace(/[\r\n]+/g, " ");
  if (/^[=+\-@]/.test(s) && !/^-?\d/.test(s)) s = "'" + s;   // never let a value run as a formula in the sheet
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csv(header: string[], rows: unknown[][]) {
  const body = [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
  return new Response(body, { headers: { ...CORS, "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store" } });
}

function unpackRows(packed: { k?: string[]; rows?: unknown[][] } | null) {
  if (!packed || !Array.isArray(packed.rows)) return [];
  const keys = Array.isArray(packed.k) ? packed.k : [];
  return packed.rows.map((row) => {
    const o: Record<string, unknown> = {};
    keys.forEach((k, i) => { if (Array.isArray(row) && row[i] !== null && row[i] !== undefined) o[k] = row[i]; });
    return o;
  }).filter((w) => !w.deleted && w.id);
}

const day = (v: unknown) => (typeof v === "string" && v.length >= 10 ? v.slice(0, 10) : "");
const gloss = (v: unknown) => String(v || "").split(/[;,]/)[0].trim().slice(0, 60);

async function statsCsv(kind: string) {
  if (kind === "daily") {
    const r = await db.from("leximeter_docs").select("activity:content->activity").eq("id", "data").maybeSingle();
    if (r.error) throw r.error;
    const act = (r.data?.activity || {}) as Record<string, Record<string, number[]>>;
    const byDay: Record<string, number[]> = {};
    Object.values(act).forEach((days) => Object.entries(days || {}).forEach(([d, arr]) => {
      if (!DAY_RE.test(d) || !Array.isArray(arr)) return;
      const t = byDay[d] || (byDay[d] = ACTIVITY_KEYS.map(() => 0));
      ACTIVITY_KEYS.forEach((_, i) => { t[i] += Number(arr[i]) || 0; });
    }));
    const rows = Object.keys(byDay).sort().map((d) => [d, ...byDay[d]]);
    return csv(["Date", "Reviews", "Again", "Learned", "Started learning", "Sorted", "Stories", "Story words", "Delivered to Kindle", "Off-list words", "Words added"], rows);
  }
  if (kind === "words" || kind === "summary") {
    const r = await db.from("leximeter_docs").select("packed:content->packed, updated_at").eq("id", "data").maybeSingle();
    if (r.error) throw r.error;
    const words = unpackRows(r.data?.packed || null);
    if (kind === "summary") {
      const rd = await db.from("leximeter_docs").select("stories:content->stories, done:content->done, updated_at").eq("id", "reader").maybeSingle();
      if (rd.error) throw rd.error;
      const ready = Array.isArray(rd.data?.stories) ? rd.data!.stories as { id?: string }[] : [];
      const done = (rd.data?.done && typeof rd.data.done === "object" ? rd.data.done : {}) as Record<string, unknown>;
      const total = await db.from("leximeter_stories").select("id", { count: "exact", head: true });
      const ev = await db.from("leximeter_word_events").select("id", { count: "exact", head: true });
      return csv(["Item", "Value"], [
        ["Data pulled at (UTC)", new Date().toISOString().slice(0, 16).replace("T", " ")],
        ["Words last synced (UTC)", String(r.data?.updated_at || "").slice(0, 16).replace("T", " ")],
        ["Words in list", words.length],
        ["Reader stories ready", ready.filter((s) => s && s.id && !done[s.id]).length],
        ["Reader stories finished", Object.keys(done).length],
        ["Stories saved in history", total.count ?? ""],
        ["Word events logged", ev.count ?? ""],
      ]);
    }
    const order: Record<string, number> = { learning: 0, dont_know: 1, known: 2, ignored: 3, new: 4 };
    const rows = words
      .map((w): Record<string, unknown> & { status: string } => ({ ...w, status: String(w.status || "new") }))
      .sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || (Number(a.rank) || 999999) - (Number(b.rank) || 999999))
      .map((w) => [w.word, gloss(w.meaning), w.pos || "", w.rank ?? "", w.status, day(w.statusAt), day(w.learningStartedAt),
        day(w.firstKnownAt), day(w.matureAt), w.reviewCount || 0, w.lapses || 0, w.relapses || 0,
        Math.round((Number(w.easeFactor) || 2.5) * 100) / 100, w.interval || 0, w.maxInterval || 0, day(w.nextReview),
        w.storyUses || 0, w.storyHits || 0, w.daysToLearn || 0, w.storiesToLearn || 0, w.source || "core"]);
    return csv(["Word", "Meaning", "Part of speech", "Rank", "Status", "Status since", "Started learning", "First known",
      "Mature", "Reviews", "Lapses", "Relapses", "Ease", "Interval (days)", "Longest interval", "Next review",
      "Story uses", "Story hits", "Days to learn", "Stories to learn", "Source"], rows);
  }
  if (kind === "stories") {
    const { data, error } = await db.from("leximeter_stories")
      .select("id, created_at, story_date, source, title, model, topic, target_word_count, learning_words, known_words, off_list_rate, usage")
      .order("created_at", { ascending: true }).limit(20000);
    if (error) throw error;
    const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
    const rows = (data || []).map((s) => {
      const u = (s.usage || {}) as Record<string, number>;
      const learn = Array.isArray(s.learning_words) ? s.learning_words as { isNew?: boolean }[] : [];
      return [s.id, String(s.created_at).slice(0, 16).replace("T", " "), day(s.created_at), s.source, s.title || "", s.model || "",
        s.topic || "", s.target_word_count ?? "", learn.length, learn.filter((w) => w && w.isNew).length, len(s.known_words),
        s.off_list_rate ?? "", u.calls ?? "", u.prompt_tokens ?? "", u.cached_tokens ?? "", u.cache_write_tokens ?? "",
        u.completion_tokens ?? "", u.reasoning_tokens ?? ""];
    });
    return csv(["Story id", "Created (UTC)", "Date", "Source", "Title", "Model", "Topic", "Target length", "Learning words",
      "New learning words", "Known words", "Off-list %", "API calls", "Input tokens", "Cached tokens", "Cache write tokens",
      "Output tokens", "Reasoning tokens"], rows);
  }
  // events
  const rows = (await readAll("leximeter_word_events", "at", true, 500000) as Record<string, unknown>[]).map((e) => [
    String(e.at).slice(0, 16).replace("T", " "), e.day, e.word, e.type, e.via ?? "", e.from_status ?? "", e.to_status ?? "",
    e.grade ?? "", e.outcome ?? "", e.interval_after ?? "", e.ease ?? ""]);
  return csv(["Time (UTC)", "Date", "Word", "Type", "Via", "From", "To", "Grade", "Outcome", "Interval after", "Ease"], rows);
}

// Constant-time compare for the stats key
function sameKey(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const cronSecret = req.headers.get("x-cron-secret");
    if (cronSecret !== null) {
      const { data: expected, error } = await db.rpc("leximeter_cron_secret");
      if (error) throw error;
      if (!expected || cronSecret !== expected) return json({ error: "Bad cron secret" }, 401);
      const result = await tick();
      console.log("tick", JSON.stringify(result));
      return json(result);
    }
    const statsKind = req.method === "GET" ? new URL(req.url).searchParams.get("stats") : null;
    if (statsKind !== null) {
      const { data: expected, error } = await db.rpc("leximeter_stats_key");
      if (error) throw error;
      if (!sameKey(new URL(req.url).searchParams.get("key") || "", String(expected || ""))) return json({ error: "Bad stats key" }, 401);
      if (!STATS.includes(statsKind)) return json({ error: "Unknown stats table" }, 400);
      return await statsCsv(statsKind);
    }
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
      if (doc === "jobstatus") {
        const token = Deno.env.get("GITHUB_DISPATCH_TOKEN") || req.headers.get("x-lexi-token") || "";
        const afterParam = new URL(req.url).searchParams.get("after");
        const after = Date.parse(afterParam || "") || 0;
        const runs = await recentRuns(token);
        if (runs === null) return json({ found: false, error: "GitHub refused to list the story job's runs" });
        // Without "after": only a job that is running now (the Kindle asks this to go back to a job in progress)
        const run = runs.find((r) => ACTIVE.includes(r.status)) ||
          (afterParam ? runs.find((r) => Date.parse(r.created_at) >= after - 120000) : undefined);
        if (!run) return json({ found: false });
        let step = "", doneSteps = 0, total = 0, story = "";
        let progress: Record<string, unknown> | null = null;
        const pr = await db.from("leximeter_docs").select("content").eq("id", "jobprogress").maybeSingle();
        const pc = pr.data?.content as Record<string, unknown> | undefined;
        if (pc && String(pc.runId || "") === String(run.id)) {
          progress = { ...pc, ageSeconds: Math.max(0, Math.round((Date.now() - (Date.parse(String(pc.at || "")) || 0)) / 1000)) };
        }
        const jr = await fetch(`https://api.github.com/repos/${REPO}/actions/runs/${run.id}/jobs`, { headers: gh(token) });
        if (jr.ok) {
          const steps = ((await jr.json()).jobs?.[0]?.steps || []) as { name: string; status: string; conclusion: string | null }[];
          total = steps.length;
          doneSteps = steps.filter((x) => x.status === "completed").length;
          const cur = steps.find((x) => x.status === "in_progress") || steps.filter((x) => x.status === "completed" && x.conclusion !== "skipped").pop();
          step = cur ? cur.name : "";
          const refill = steps.find((x) => x.name.includes("Refill"));
          story = refill ? (refill.conclusion || refill.status) : "";   // "skipped" = VAULT_PIN missing
        }
        return json({
          found: true, id: run.id, status: run.status, conclusion: run.conclusion, event: run.event, step, done: doneSteps, total, story, progress,
          runAge: Math.max(0, Math.round((Date.now() - Date.parse(run.created_at)) / 1000)),
          createdAt: run.created_at, startedAt: run.run_started_at || null, updatedAt: run.updated_at,
        });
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
        const using = serverToken ? "server" : "device";
        const runs = await recentRuns(serverToken || caller);
        if (runs && runs.some((r) => ACTIVE.includes(r.status))) return json({ ok: true, status: 204, running: true, using });
        const d = await dispatch(serverToken || caller, true);
        return json({
          ok: d.ok,
          status: d.status,
          message: d.message,
          using,
          deviceScopes: serverToken ? undefined : scopes.get(await sha256(caller)) || "",
        });
      }
      if (doc === "jobprogress") {
        // The running story job reports what it is doing; no compare-and-set (one writer, overwritten each time)
        if (!body.content || typeof body.content !== "object") return json({ error: "Missing content" }, 400);
        const { error } = await db.from("leximeter_docs").upsert({ id: "jobprogress", content: body.content, updated_at: new Date().toISOString() });
        if (error) throw error;
        return json({ ok: true });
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
