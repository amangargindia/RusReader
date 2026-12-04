-- Story history also links the other listed words a story used (new / "do not know" words), role 'other'.
alter table public.leximeter_stories add column if not exists other_words jsonb;
alter table public.leximeter_story_words drop constraint if exists leximeter_story_words_role_check;
alter table public.leximeter_story_words add constraint leximeter_story_words_role_check check (role in ('learning', 'known', 'other'));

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
    prompt, model, topic, target_word_count, requested_length, blocks, grammar_summary, off_list_words, learning_words, known_words,
    other_words, usage)
  values (p->>'clientId', nullif(p->>'createdAt', '')::timestamptz, nullif(p->>'storyDate', '')::date,
    coalesce(nullif(p->>'source', ''), 'generated'), p->>'language', p->>'title', coalesce(p->>'storyMarkdown', ''), p->>'rawOutput',
    p->>'prompt', p->>'model', p->>'topic', nullif(p->>'targetWordCount', '')::int, nullif(p->>'requestedLength', '')::int,
    p->'blocks', p->'grammarSummary', p->'offListWords', p->'learningWords', p->'knownWords', p->'otherWords', p->'usage')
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
