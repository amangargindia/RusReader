-- Story history: every story LexiMeter creates (generated, daily Kindle run, or pasted back), kept for later use.
-- leximeter_story_words links each story to the words it was built for (word ids match the app's word list).
-- Only the leximeter-sync edge function (service role) touches these; RLS with no policies blocks anon/authenticated.
create table public.leximeter_stories (
  id bigint generated always as identity primary key,
  client_id text not null unique,          -- set by the app; makes retries idempotent
  created_at timestamptz not null default now(),
  generated_at timestamptz,                -- when the device made it
  story_date date,
  source text not null default 'generated', -- generated | daily | pasted
  language text,
  title text,
  story_markdown text not null,            -- the full interlinear story (RU / EN: / GR:) + Grammar Summary
  raw_output text,                          -- exactly what the model (or the paste) returned
  prompt text,                              -- the prompt that produced it
  model text,
  topic text,
  target_word_count int,
  requested_length int,
  blocks jsonb,                             -- [{ru, en, gr}] one per sentence
  grammar_summary jsonb,                    -- ["Genitive: ...", ...]
  off_list_words jsonb,
  learning_words jsonb,                     -- [{id, word, meaning, pos, role, isNew, hits}]
  known_words jsonb,
  usage jsonb
);
create index leximeter_stories_created_idx on public.leximeter_stories (created_at desc);

create table public.leximeter_story_words (
  story_id bigint not null references public.leximeter_stories (id) on delete cascade,
  word_id text not null,
  word text not null,
  role text not null check (role in ('learning', 'known')),
  is_new boolean not null default false,
  hits int,
  primary key (story_id, word_id, role)
);
create index leximeter_story_words_word_idx on public.leximeter_story_words (word_id);

alter table public.leximeter_stories enable row level security;
alter table public.leximeter_story_words enable row level security;
revoke all on public.leximeter_stories, public.leximeter_story_words from anon, authenticated;

-- Saves one story and its word links in one transaction. Returns the story id (existing one if already saved).
create or replace function public.leximeter_save_story(p jsonb)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
begin
  select id into v_id from leximeter_stories where client_id = p->>'clientId';
  if v_id is not null then return v_id; end if;

  insert into leximeter_stories (client_id, generated_at, story_date, source, language, title, story_markdown, raw_output,
    prompt, model, topic, target_word_count, requested_length, blocks, grammar_summary, off_list_words, learning_words, known_words, usage)
  values (p->>'clientId', nullif(p->>'createdAt', '')::timestamptz, nullif(p->>'storyDate', '')::date,
    coalesce(nullif(p->>'source', ''), 'generated'), p->>'language', p->>'title', coalesce(p->>'storyMarkdown', ''), p->>'rawOutput',
    p->>'prompt', p->>'model', p->>'topic', nullif(p->>'targetWordCount', '')::int, nullif(p->>'requestedLength', '')::int,
    p->'blocks', p->'grammarSummary', p->'offListWords', p->'learningWords', p->'knownWords', p->'usage')
  returning id into v_id;

  insert into leximeter_story_words (story_id, word_id, word, role, is_new, hits)
  select v_id, w->>'id', coalesce(w->>'word', ''), w->>'role', coalesce((w->>'isNew')::boolean, false), nullif(w->>'hits', '')::int
  from jsonb_array_elements(coalesce(p->'learningWords', '[]'::jsonb) || coalesce(p->'knownWords', '[]'::jsonb)) w
  where w->>'id' is not null and w->>'role' in ('learning', 'known')
  on conflict do nothing;

  return v_id;
end;
$$;
revoke execute on function public.leximeter_save_story(jsonb) from public, anon, authenticated;
grant execute on function public.leximeter_save_story(jsonb) to service_role;
