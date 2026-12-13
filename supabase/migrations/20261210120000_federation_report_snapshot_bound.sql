-- Keep every remote post reportable: bound the image list in the report snapshot.
--
-- 20261210100000_federation_report_block.sql copies the post card's whole image_urls array into
-- saker_fed.reports.snapshot, which has an 8,192-byte check. A card may hold up to ten image URLs
-- of up to 2,000 characters each (saker_fed.clean_card), so a server could send a post whose
-- report insert always fails the check, making it impossible to report. (Codex review on PR 208.)
--
-- federation_report now keeps image URLs, in order, only while their serialized total stays
-- within 4,000 bytes, and records how many it left out in image_urls_omitted. With the title
-- (200 characters) and caption (280 characters) that keeps the snapshot well under 8,192 bytes.
-- Everything else in the function is unchanged; CREATE OR REPLACE keeps its grants.

begin;

create or replace function public.federation_report(
  p_account_id uuid,
  p_post_id uuid,
  p_reason text,
  p_note text default null,
  p_comment_id text default null,
  p_comment_author text default null,
  p_comment_body text default null
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  reason text := public._normalize_content_report_reason(p_reason);
  note text := public._normalize_content_report_note(p_note);
  comment_id text := nullif(btrim(coalesce(p_comment_id, '')), '');
  acc_id uuid;
  acc_origin text;
  acc_username text;
  card jsonb;
  stored_comment jsonb;
  author_origin text;
  author_name text;
  snap jsonb;
  existing uuid;
  new_id uuid;
begin
  if caller is null then raise exception 'Not authenticated'; end if;
  if p_account_id is null or p_post_id is null then
    raise exception 'Report target is required' using errcode = '22023';
  end if;
  if comment_id is not null and char_length(comment_id) > 64 then
    raise exception 'Report target is required' using errcode = '22023';
  end if;

  select a.id, a.origin, a.username, p.card
    into acc_id, acc_origin, acc_username, card
    from saker_fed.following f
    join saker_fed.accounts a on a.id = f.account_id
    join saker_fed.posts p on p.following_id = f.id and p.remote_post_id = p_post_id
   where f.user_id = caller and f.account_id = p_account_id
   limit 1;
  if acc_id is null then
    raise exception 'Post not found or not visible' using errcode = 'P0002';
  end if;

  select r.id into existing
    from saker_fed.reports r
   where r.reporter_user_id = caller and r.target_id = p_post_id
     and coalesce(r.remote_comment_id, '') = coalesce(comment_id, '')
     and r.status = 'open'
   limit 1;
  if existing is not null then
    return jsonb_build_object('report_id', existing, 'status', 'open',
                              'created', false, 'already_reported', true);
  end if;

  -- The same limits as reports on this server, counted across both kinds.
  if (select count(*) from saker_fed.reports r
       where r.reporter_user_id = caller and r.created_at >= now() - interval '1 day')
     + (select count(*) from public.content_reports cr
         where cr.reporter_user_id = caller and cr.created_at >= now() - interval '1 day')
     >= 20 then
    raise exception 'Daily report limit reached';
  end if;
  if (select count(*) from saker_fed.reports r
       where r.reporter_user_id = caller and r.created_at >= now() - interval '10 minutes')
     + (select count(*) from public.content_reports cr
         where cr.reporter_user_id = caller and cr.created_at >= now() - interval '10 minutes')
     >= 5 then
    raise exception 'Too many reports submitted in a short period';
  end if;

  if comment_id is null then
    author_origin := acc_origin;
    author_name := acc_username;
    snap := jsonb_build_object(
      'post_date', card ->> 'post_date',
      'post_type', card ->> 'post_type',
      'title', left(coalesce(card ->> 'title', ''), 200),
      'caption', left(coalesce(card ->> 'caption', ''), 280),
      'image_urls', (
        select coalesce(jsonb_agg(u.url order by u.ord), '[]'::jsonb)
          from (select e.value as url, e.ord,
                       sum(octet_length(e.value::text) + 1) over (order by e.ord) as running
                  from jsonb_array_elements(
                         case when jsonb_typeof(card -> 'image_urls') = 'array'
                              then card -> 'image_urls' else '[]'::jsonb end
                       ) with ordinality as e(value, ord)) u
         where u.running <= 4000),
      'image_urls_omitted', (
        select count(*)
          from (select sum(octet_length(e.value::text) + 1) over (order by e.ord) as running
                  from jsonb_array_elements(
                         case when jsonb_typeof(card -> 'image_urls') = 'array'
                              then card -> 'image_urls' else '[]'::jsonb end
                       ) with ordinality as e(value, ord)) u
         where u.running > 4000)
    );
  else
    select c into stored_comment
      from jsonb_array_elements(coalesce(card -> 'comments', '[]'::jsonb)) c
     where c ->> 'id' = comment_id
     limit 1;
    select ca.origin, ca.username into author_origin, author_name
      from saker_fed.comment_author(
             coalesce(stored_comment ->> 'author', p_comment_author), acc_origin) ca;
    if author_origin is null then
      -- Unreadable author: keep what was shown, under the post's server.
      author_origin := acc_origin;
      author_name := left(coalesce(stored_comment ->> 'author', p_comment_author, 'unknown'), 120);
    end if;
    snap := jsonb_build_object(
      'post_date', card ->> 'post_date',
      'post_caption', left(coalesce(card ->> 'caption', ''), 280),
      'comment_body', left(coalesce(stored_comment ->> 'body', p_comment_body, ''), 1000),
      'comment_from', case when stored_comment is null then 'reporter' else 'stored' end
    );
  end if;

  insert into saker_fed.reports (
    reporter_user_id, target_type, target_id, remote_comment_id,
    origin, username, reason, reporter_note, snapshot
  )
  values (
    caller,
    case when comment_id is null then 'remote_post' else 'remote_comment' end,
    p_post_id, comment_id, author_origin, author_name, reason, note, snap
  )
  returning id into new_id;

  return jsonb_build_object('report_id', new_id, 'status', 'open',
                            'created', true, 'already_reported', false);
end
$$;

commit;
