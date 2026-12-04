-- Learning history: one row per word event (status change, review, milestone, word added), written by the app's
-- event outbox through the leximeter-sync edge function. Append-only; client_id makes retries idempotent.
create table public.leximeter_word_events (
  id bigint generated always as identity primary key,
  client_id text not null unique,
  received_at timestamptz not null default now(),
  at timestamptz not null,                 -- when it happened on the device
  day date not null,                       -- the device's local date
  device_id text,
  word_id text not null,
  word text not null default '',
  type text not null check (type in ('status', 'review', 'milestone', 'add')),
  via text,                                -- sort | review | edit | story | queue | rules | undo | custom | offlist | app
  from_status text,
  to_status text,
  grade text,                              -- review: again | good | graduate
  outcome text,                            -- review: again | learning_step | graduated | known_advanced | ...
  interval_before int,
  interval_after int,
  ease numeric(4, 2),
  lapses int,
  reps int,
  milestone text,                          -- milestone: mature
  detail jsonb
);
create index leximeter_word_events_word_idx on public.leximeter_word_events (word_id, at);
create index leximeter_word_events_day_idx on public.leximeter_word_events (day);

alter table public.leximeter_word_events enable row level security;
revoke all on public.leximeter_word_events from anon, authenticated;

-- Story vocabulary check (off-list words) kept with each story (save function based on 20261204130000, + vocab_check)
alter table public.leximeter_stories add column if not exists vocab_check jsonb;
alter table public.leximeter_stories add column if not exists off_list_rate numeric(5, 1);

create or replace function public.leximeter_save_story(p jsonb)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
  v_rate text := p->'vocabCheck'->>'rate';
begin
  select id into v_id from leximeter_stories where client_id = p->>'clientId';
  if v_id is not null then return v_id; end if;

  insert into leximeter_stories (client_id, generated_at, story_date, source, language, title, story_markdown, raw_output,
    prompt, model, topic, target_word_count, requested_length, blocks, grammar_summary, off_list_words, learning_words, known_words,
    other_words, usage, vocab_check, off_list_rate)
  values (p->>'clientId', nullif(p->>'createdAt', '')::timestamptz, nullif(p->>'storyDate', '')::date,
    coalesce(nullif(p->>'source', ''), 'generated'), p->>'language', p->>'title', coalesce(p->>'storyMarkdown', ''), p->>'rawOutput',
    p->>'prompt', p->>'model', p->>'topic', nullif(p->>'targetWordCount', '')::int, nullif(p->>'requestedLength', '')::int,
    p->'blocks', p->'grammarSummary', p->'offListWords', p->'learningWords', p->'knownWords', p->'otherWords', p->'usage',
    p->'vocabCheck', case when v_rate ~ '^[0-9]+(\.[0-9]+)?$' then least(v_rate::numeric, 9999) else null end)
  returning id into v_id;

  insert into leximeter_story_words (story_id, word_id, word, role, is_new, hits)
  select v_id, w->>'id', coalesce(w->>'word', ''), w->>'role', coalesce((w->>'isNew')::boolean, false), nullif(w->>'hits', '')::int
  from jsonb_array_elements(coalesce(p->'learningWords', '[]'::jsonb) || coalesce(p->'knownWords', '[]'::jsonb)
    || coalesce(p->'otherWords', '[]'::jsonb)) w
  where w->>'id' is not null and w->>'role' in ('learning', 'known', 'other')
  on conflict do nothing;

  return v_id;
end;
$$;
revoke execute on function public.leximeter_save_story(jsonb) from public, anon, authenticated;
grant execute on function public.leximeter_save_story(jsonb) to service_role;
