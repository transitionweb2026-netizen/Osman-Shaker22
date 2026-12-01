-- =============================================================================
-- RUN ONLY IN DR. OTHMAN SHAKER'S PROJECT:
--   https://supabase.com/dashboard/project/pbzdlhuhilmotmdnyzfk/sql/new
--
--  1. Replaces "طب الأورام" everywhere in the CMS (pages, settings and every
--     catalog entry, drafts and published) with
--     "جراحة عامة وجراحة الأورام وجراحة المناظير": the specialty under the
--     doctor's name, the footer description, the About page title.
--  2. Rewrites the texts that still described oncology care (search titles and
--     descriptions, sharing image text, About page specialties intro) for
--     general, oncologic and laparoscopic surgery, in Arabic and English.
--  3. Clinic address: "أعلى معرض سهم للأجهزة الكهربائية".
--
-- A text changes only while it still has its old wording, so later edits in
-- the CMS are never overwritten. One transaction: if any check fails, nothing
-- changes. Safe to run again.
-- =============================================================================

begin;

-- Safety check: Dr. Othman Shaker's project only (other CMS projects share these tables)
do $$
begin
  if not exists (select 1 from public.cms_service_groups where slug = 'medical-specialties')
     or not exists (select 1 from public.cms_service_groups where slug = 'consultation-care') then
    raise exception 'Wrong project: this file is for Dr. Othman Shaker''s website (Supabase project pbzdlhuhilmotmdnyzfk). Nothing was changed.';
  end if;
end $$;

-- 1. Every "طب الأورام" (with or without the hamza) -------------------------------------
do $$
declare
  new_text constant text := 'جراحة عامة وجراحة الأورام وجراحة المناظير';
  t text;
begin
  foreach t in array array['cms_documents', 'cms_service_groups', 'cms_services', 'cms_videos', 'cms_reviews',
                           'cms_faq_categories', 'cms_faqs', 'cms_articles', 'cms_career_milestones', 'cms_certificates'] loop
    execute format(
      $sql$
        update public.%1$I
        set draft = replace(replace(draft::text, 'طب الأورام', %2$L), 'طب الاورام', %2$L)::jsonb,
            published = case when published is null then null
                             else replace(replace(published::text, 'طب الأورام', %2$L), 'طب الاورام', %2$L)::jsonb end
        where draft::text ~ 'طب ال[أا]ورام' or coalesce(published::text, '') ~ 'طب ال[أا]ورام'
      $sql$,
      t, new_text);
  end loop;
end $$;

-- 2 and 3. Texts with their old wording -> new wording (draft and published) -------------
do $$
declare
  r record;
begin
  for r in
    select * from (values
    ('settings.identity', '{specialty,en}',
     'Oncology',
     'General, Oncologic & Laparoscopic Surgery'),
    ('settings.identity', '{description,en}',
     'Thoughtful oncology care built on clear explanations, individual attention and steady support — from the first consultation to follow-up.',
     'Specialized care in general, oncologic and laparoscopic surgery, built on clear explanations, individual attention and steady support — from the first consultation to follow-up.'),
    ('about.seo', '{title,en}',
     'About Dr. Othman Shaker — Oncology',
     'About Dr. Othman Shaker — General, Oncologic & Laparoscopic Surgery'),
    ('home.seo', '{title,ar}',
     'د. عثمان شاكر — رعاية مرضى الأورام',
     'د. عثمان شاكر — جراحة عامة وجراحة الأورام وجراحة المناظير'),
    ('home.seo', '{title,en}',
     'Dr. Othman Shaker — Oncology Care',
     'Dr. Othman Shaker — General, Oncologic & Laparoscopic Surgery'),
    ('home.seo', '{ogImageAlt,ar}',
     'د. عثمان شاكر — رعاية مرضى الأورام',
     'د. عثمان شاكر — جراحة عامة وجراحة الأورام وجراحة المناظير'),
    ('home.seo', '{ogImageAlt,en}',
     'Dr. Othman Shaker — Oncology care',
     'Dr. Othman Shaker — General, Oncologic & Laparoscopic Surgery'),
    ('home.seo', '{description,ar}',
     'رعاية متخصصة لمرضى الأورام تقوم على التواصل الواضح والتخطيط العلاجي الفردي. تعرّف على التخصصات والعلاجات وما يمكنك توقعه.',
     'رعاية جراحية متخصصة في الجراحة العامة وجراحة الأورام وجراحة المناظير، بتشخيص دقيق وخطة علاج واضحة لكل مريض. تعرّف على الخدمات وما يمكنك توقعه.'),
    ('home.seo', '{description,en}',
     'Thoughtful oncology care with clear communication and individualized treatment planning. Learn about specialties, treatments and what to expect.',
     'Specialized general, oncologic and laparoscopic surgery, with accurate diagnosis and a clear plan for every patient. Learn about the services and what to expect.'),
    ('about.seo', '{description,ar}',
     'تعرّف على نهج د. عثمان شاكر في رعاية مرضى الأورام، ومجالات اهتمامه، ومسيرته المهنية، وفلسفته في الرعاية.',
     'تعرّف على د. عثمان شاكر: مؤهلاته وخبراته في الجراحة العامة وجراحة الأورام وجراحة المناظير، ومسيرته المهنية، وفلسفته في الرعاية.'),
    ('about.seo', '{description,en}',
     'Dr. Othman Shaker''s approach to oncology care, areas of focus, professional journey and philosophy of care.',
     'Meet Dr. Othman Shaker: his training and experience in general, oncologic and laparoscopic surgery, his professional journey and his philosophy of care.'),
    ('services.seo', '{title,ar}',
     'خدمات علاج الأورام — د. عثمان شاكر',
     'الخدمات الجراحية — د. عثمان شاكر'),
    ('services.seo', '{title,en}',
     'Oncology Services — Dr. Othman Shaker',
     'Surgical Services — Dr. Othman Shaker'),
    ('services.seo', '{description,ar}',
     'التخصصات الطبية وعلاجات الأورام والرعاية المستمرة بشرح واضح، من الاستشارة الأولى وحتى المتابعة طويلة المدى.',
     'خدمات الجراحة العامة وجراحة الأورام وجراحة المناظير بشرح واضح لكل حالة، من الاستشارة الأولى وحتى المتابعة بعد الجراحة.'),
    ('services.seo', '{description,en}',
     'Medical specialties, cancer treatments and ongoing care, explained clearly — from the first consultation to long-term follow-up.',
     'General, oncologic and laparoscopic surgery services, explained clearly for each case — from the first consultation to follow-up after surgery.'),
    ('videos.seo', '{description,ar}',
     'فيديوهات قصيرة وواضحة عن رعاية الأورام والعلاجات والحياة اليومية، للمرضى وعائلاتهم.',
     'فيديوهات توعوية قصيرة من د. عثمان شاكر عن الجراحة العامة وجراحة الأورام وجراحة المناظير، للمرضى وعائلاتهم.'),
    ('videos.seo', '{description,en}',
     'Short, clear videos about cancer care, treatments and everyday wellbeing, for patients and families.',
     'Short educational videos from Dr. Othman Shaker on general, oncologic and laparoscopic surgery, for patients and their families.'),
    ('articles.seo', '{description,ar}',
     'مقالات واضحة وعملية عن رعاية الأورام والعلاجات والحياة اليومية، للمرضى وعائلاتهم.',
     'مقالات طبية عن الجراحة العامة وجراحة الأورام وجراحة المناظير، تساعدك على فهم حالتك وخيارات العلاج المتاحة.'),
    ('articles.seo', '{description,en}',
     'Clear, practical articles about cancer care, treatments and everyday wellbeing, for patients and families.',
     'Medical articles on general, oncologic and laparoscopic surgery that help you understand your condition and the treatment options.'),
    ('about.specialties', '{description,ar}',
     'خمسة مجالات في رعاية الأورام، وتجد القائمة الكاملة بالتفاصيل في صفحة الخدمات.',
     'أبرز مجالات الجراحة العامة وجراحة الأورام وجراحة المناظير، وتجد القائمة الكاملة بالتفاصيل في صفحة الخدمات.'),
    ('about.specialties', '{description,en}',
     'Five areas of oncology care. The full catalog, with detailed information, is on the Services page.',
     'Key areas of general, oncologic and laparoscopic surgery. The full list, with detailed information, is on the Services page.'),
    ('settings.contact', '{clinic,address,ar}',
     '86 شارع أحمد الزمر، امتداد ذاكر حسين، أمام مستشفى النهار الوفاء والأمل، أعلى سهم للأجهزة الإلكترونية، مدينة نصر، القاهرة',
     '86 شارع أحمد الزمر، امتداد ذاكر حسين، أمام مستشفى النهار الوفاء والأمل، أعلى معرض سهم للأجهزة الكهربائية، مدينة نصر، القاهرة'),
    ('settings.contact', '{clinic,address,en}',
     '86 Ahmed El-Zomor St., Zaker Hussein extension, opposite Al-Nahar Al-Wafaa Wal-Amal Hospital, above Sahm Electronics, Nasr City, Cairo',
     '86 Ahmed El-Zomor St., Zaker Hussein extension, opposite Al-Nahar Al-Wafaa Wal-Amal Hospital, above the Sahm electrical appliances showroom, Nasr City, Cairo')
    ) as v(doc_key, path, old_value, new_value)
  loop
    update public.cms_documents
    set draft = jsonb_set(draft, r.path::text[], to_jsonb(r.new_value))
    where key = r.doc_key and draft #>> r.path::text[] = r.old_value;

    update public.cms_documents
    set published = jsonb_set(published, r.path::text[], to_jsonb(r.new_value))
    where key = r.doc_key and published #>> r.path::text[] = r.old_value;
  end loop;
end $$;

commit;

-- Expected: the new specialty and address, and 0 places left with "طب الأورام"
select (select published #>> '{specialty,ar}' from public.cms_documents where key = 'settings.identity') as specialty,
       (select published #>> '{title,ar}' from public.cms_documents where key = 'home.seo') as home_title,
       (select published #>> '{clinic,address,ar}' from public.cms_documents where key = 'settings.contact') as address,
       (select count(*) from public.cms_documents
         where draft::text ~ 'طب ال[أا]ورام' or coalesce(published::text, '') ~ 'طب ال[أا]ورام') as places_left;
