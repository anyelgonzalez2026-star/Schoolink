-- Schoolink production Row Level Security.
-- The Next.js server uses the Postgres service connection. These policies protect
-- the public Supabase Data API, so anon and authenticated clients can only read
-- their own school-scoped rows. Every write through the Data API is denied.

CREATE OR REPLACE FUNCTION public.schoolink_uid() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM public.users WHERE auth_user_id = auth.uid() AND status = 'active' LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.schoolink_school() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT school_id FROM public.users
  WHERE auth_user_id = auth.uid() AND status = 'active' AND membership_status = 'verified'
  LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.schoolink_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT role FROM public.users
  WHERE auth_user_id = auth.uid() AND status = 'active' AND membership_status = 'verified'
  LIMIT 1
$$;

REVOKE ALL ON FUNCTION public.schoolink_uid() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.schoolink_school() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.schoolink_role() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.schoolink_uid() TO authenticated;
GRANT EXECUTE ON FUNCTION public.schoolink_school() TO authenticated;
GRANT EXECUTE ON FUNCTION public.schoolink_role() TO authenticated;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
  END LOOP;
END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon;

-- Remove older policy versions so this file is repeatable.
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT schemaname, tablename, policyname FROM pg_policies WHERE schemaname = 'public' LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, p.tablename);
  END LOOP;
END $$;

-- Identity and school
CREATE POLICY users_read ON public.users FOR SELECT TO authenticated
USING (
  id = public.schoolink_uid()
  OR (
    school_id = public.schoolink_school()
    AND status = 'active'
    AND public.schoolink_role() IN ('teacher','assistant','substitute','principal','admin','counselor','it_admin','librarian','district_admin')
  )
);

CREATE POLICY schools_read ON public.schools FOR SELECT TO authenticated
USING (id = public.schoolink_school());

-- Public, read-only directory and school requests. Writes stay on the server.
CREATE POLICY school_directory_read ON public.school_directory FOR SELECT TO authenticated
USING (status = 'published');

CREATE POLICY school_requests_read ON public.school_requests FOR SELECT TO authenticated
USING (
  user_id = public.schoolink_uid()
  -- Directory review runs through the server; admins do not read other users' requests over REST.
  OR (public.schoolink_role() = 'district_admin' AND public.schoolink_school() IS NULL)
);

CREATE POLICY districts_read ON public.districts FOR SELECT TO authenticated
USING (id = (SELECT district_id FROM public.users WHERE id = public.schoolink_uid()));

CREATE POLICY registry_read ON public.registry FOR SELECT TO authenticated USING (true);

-- Classroom data
CREATE POLICY classes_read ON public.classes FOR SELECT TO authenticated
USING (school_id = public.schoolink_school());

CREATE POLICY enrollments_read ON public.enrollments FOR SELECT TO authenticated
USING (user_id = public.schoolink_uid() OR class_id IN (SELECT id FROM public.classes WHERE school_id = public.schoolink_school()));

CREATE POLICY assignments_read ON public.assignments FOR SELECT TO authenticated
USING (school_id = public.schoolink_school());

CREATE POLICY submissions_read ON public.submissions FOR SELECT TO authenticated
USING (
  student_id = public.schoolink_uid()
  OR (
    public.schoolink_role() IN ('teacher','assistant','substitute','principal','admin','counselor','it_admin','librarian')
    AND student_id IN (SELECT id FROM public.users WHERE school_id = public.schoolink_school())
  )
  OR student_id IN (SELECT student_id FROM public.parent_links WHERE parent_id = public.schoolink_uid() AND status = 'verified')
);

CREATE POLICY attendance_read ON public.attendance FOR SELECT TO authenticated
USING (
  student_id = public.schoolink_uid()
  OR (
    public.schoolink_role() IN ('teacher','assistant','substitute','principal','admin','counselor','it_admin')
    AND student_id IN (SELECT id FROM public.users WHERE school_id = public.schoolink_school())
  )
  OR student_id IN (SELECT student_id FROM public.parent_links WHERE parent_id = public.schoolink_uid() AND status = 'verified')
);

CREATE POLICY parent_links_read ON public.parent_links FOR SELECT TO authenticated
USING (
  parent_id = public.schoolink_uid()
  OR (
    public.schoolink_role() IN ('admin','principal','counselor')
    AND student_id IN (SELECT id FROM public.users WHERE school_id = public.schoolink_school())
  )
);

CREATE POLICY verification_read ON public.verification_requests FOR SELECT TO authenticated
USING (
  user_id = public.schoolink_uid()
  OR (public.schoolink_role() IN ('admin','principal') AND school_id = public.schoolink_school())
);

-- Documents and files
CREATE POLICY docs_read ON public.docs FOR SELECT TO authenticated
USING (
  owner_id = public.schoolink_uid()
  OR (
    school_id = public.schoolink_school()
    AND (
      public.schoolink_role() IN ('admin','principal','it_admin')
      OR EXISTS (
        SELECT 1 FROM public.records r
        WHERE r.app = 'doc_share' AND r.status = 'active' AND r.school_id = docs.school_id
          AND (r.meta::jsonb ->> 'doc_id') = docs.id
          AND (r.meta::jsonb ->> 'user_id') = public.schoolink_uid()
      )
      OR visibility = 'school'
      OR (
        visibility = 'class' AND class_id IS NOT NULL AND (
          EXISTS (
            SELECT 1 FROM public.classes c
            WHERE c.id = docs.class_id AND c.school_id = docs.school_id AND c.teacher_id = public.schoolink_uid()
          )
          OR EXISTS (
            SELECT 1 FROM public.enrollments e
            WHERE e.class_id = docs.class_id AND e.user_id = public.schoolink_uid()
          )
          OR public.schoolink_role() IN ('counselor','librarian','it_admin')
          OR EXISTS (
            SELECT 1 FROM public.enrollments e
            JOIN public.parent_links pl ON pl.student_id = e.user_id AND pl.parent_id = public.schoolink_uid() AND pl.status = 'verified'
            WHERE e.class_id = docs.class_id
          )
        )
      )
    )
  )
);

CREATE POLICY decks_read ON public.decks FOR SELECT TO authenticated
USING (
  owner_id = public.schoolink_uid()
  OR (
    school_id = public.schoolink_school()
    AND (
      public.schoolink_role() IN ('admin','principal')
      OR visibility = 'school'
      OR (
        visibility = 'class' AND class_id IS NOT NULL AND (
          EXISTS (
            SELECT 1 FROM public.classes c
            WHERE c.id = decks.class_id AND c.school_id = decks.school_id AND c.teacher_id = public.schoolink_uid()
          )
          OR EXISTS (
            SELECT 1 FROM public.enrollments e
            WHERE e.class_id = decks.class_id AND e.user_id = public.schoolink_uid()
          )
          OR public.schoolink_role() IN ('counselor','librarian','it_admin')
          OR EXISTS (
            SELECT 1 FROM public.enrollments e
            JOIN public.parent_links pl ON pl.student_id = e.user_id AND pl.parent_id = public.schoolink_uid() AND pl.status = 'verified'
            WHERE e.class_id = decks.class_id
          )
        )
      )
    )
  )
);

CREATE POLICY files_read ON public.files FOR SELECT TO authenticated
USING (
  owner_id = public.schoolink_uid()
  OR id IN (SELECT file_id FROM public.file_shares WHERE user_id = public.schoolink_uid())
  OR (
    school_id = public.schoolink_school()
    AND (
      public.schoolink_role() IN ('admin','principal','it_admin')
      OR (
        deleted_at IS NULL
        AND (
          visibility = 'school'
          OR (
            visibility = 'class' AND class_id IS NOT NULL AND (
              EXISTS (
                SELECT 1 FROM public.classes c
                WHERE c.id = files.class_id AND c.school_id = files.school_id AND c.teacher_id = public.schoolink_uid()
              )
              OR EXISTS (
                SELECT 1 FROM public.enrollments e
                WHERE e.class_id = files.class_id AND e.user_id = public.schoolink_uid()
              )
              OR public.schoolink_role() IN ('counselor','librarian','it_admin')
              OR EXISTS (
                SELECT 1 FROM public.enrollments e
                JOIN public.parent_links pl ON pl.student_id = e.user_id AND pl.parent_id = public.schoolink_uid() AND pl.status = 'verified'
                WHERE e.class_id = files.class_id
              )
            )
          )
          OR (
            storage_bucket = 'student-portfolios'
            AND (
              public.schoolink_role() = 'counselor'
              OR (
                public.schoolink_role() IN ('teacher','assistant','substitute')
                AND EXISTS (
                  SELECT 1 FROM public.enrollments e JOIN public.classes c ON c.id = e.class_id
                  WHERE e.user_id = files.owner_id AND c.teacher_id = public.schoolink_uid()
                )
              )
              OR (
                public.schoolink_role() = 'parent'
                AND EXISTS (
                  SELECT 1 FROM public.parent_links pl
                  WHERE pl.parent_id = public.schoolink_uid() AND pl.student_id = files.owner_id AND pl.status = 'verified'
                )
              )
            )
          )
        )
      )
    )
  )
);

CREATE POLICY folders_read ON public.folders FOR SELECT TO authenticated
USING (owner_id = public.schoolink_uid() OR (school_id = public.schoolink_school() AND public.schoolink_role() IN ('admin','principal','it_admin')));

-- Communication
CREATE POLICY threads_read ON public.threads FOR SELECT TO authenticated
USING (id IN (SELECT thread_id FROM public.thread_members WHERE user_id = public.schoolink_uid()));

CREATE POLICY thread_members_read ON public.thread_members FOR SELECT TO authenticated
USING (thread_id IN (SELECT thread_id FROM public.thread_members tm2 WHERE tm2.user_id = public.schoolink_uid()));

CREATE POLICY messages_read ON public.messages FOR SELECT TO authenticated
USING (thread_id IN (SELECT thread_id FROM public.thread_members WHERE user_id = public.schoolink_uid()));

CREATE POLICY notifications_read ON public.notifications FOR SELECT TO authenticated
USING (user_id = public.schoolink_uid());

CREATE POLICY notification_prefs_read ON public.notification_prefs FOR SELECT TO authenticated
USING (user_id = public.schoolink_uid());

CREATE POLICY events_read ON public.events FOR SELECT TO authenticated
USING (school_id = public.schoolink_school());

-- Learning content, school-scoped or public
CREATE POLICY books_read ON public.books FOR SELECT TO authenticated
USING (school_id = public.schoolink_school());

CREATE POLICY courses_read ON public.courses FOR SELECT TO authenticated
USING (school_id = public.schoolink_school() AND published = 1);

CREATE POLICY quizzes_read ON public.quizzes FOR SELECT TO authenticated
USING (school_id = public.schoolink_school() AND status = 'published');

CREATE POLICY agents_read ON public.agents FOR SELECT TO authenticated
USING (school_id = public.schoolink_school() AND status = 'active');

CREATE POLICY records_read ON public.records FOR SELECT TO authenticated
USING (school_id = public.schoolink_school() AND (visibility IN ('school','public') OR owner_id = public.schoolink_uid()));

CREATE POLICY study_sets_read ON public.study_sets FOR SELECT TO authenticated
USING (school_id = public.schoolink_school() AND (visibility IN ('school','class') OR owner_id = public.schoolink_uid()));

CREATE POLICY marketplace_read ON public.marketplace_items FOR SELECT TO authenticated
USING (school_id = public.schoolink_school() AND status = 'approved');

CREATE POLICY lesson_progress_read ON public.lesson_progress FOR SELECT TO authenticated
USING (user_id = public.schoolink_uid());

CREATE POLICY reading_progress_read ON public.reading_progress FOR SELECT TO authenticated
USING (user_id = public.schoolink_uid());

CREATE POLICY attempts_read ON public.attempts FOR SELECT TO authenticated
USING (user_id = public.schoolink_uid());

CREATE POLICY loans_read ON public.loans FOR SELECT TO authenticated
USING (user_id = public.schoolink_uid());

CREATE POLICY card_reviews_read ON public.card_reviews FOR SELECT TO authenticated
USING (user_id = public.schoolink_uid());

CREATE POLICY play_players_read ON public.play_players FOR SELECT TO authenticated
USING (user_id = public.schoolink_uid());

CREATE POLICY audit_read ON public.audit_logs FOR SELECT TO authenticated
USING (school_id = public.schoolink_school() AND public.schoolink_role() IN ('admin','principal','it_admin'));

-- sessions, invites, app_meta and all other tables intentionally have no policy:
-- direct Data API access is denied. The validated Next.js server uses the service connection.
