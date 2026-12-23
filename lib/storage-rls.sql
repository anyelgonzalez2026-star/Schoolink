-- Supabase Storage RLS for Schoolink.
-- Paths:
--   private-files/<school>/<file>            (service role only; no direct client policy)
--   school-files/<school>/<file>             (legacy school-readable files)
--   shared-resources/<school>/<file>
--   classroom-assignments/<school>/<class>/<file>
--   classroom-assignments/<school>/<class>/submissions/<student>/<file>
--   student-portfolios/<school>/<student>/<file>
-- The server uses the service role after its own checks. These policies protect
-- direct Storage API access from authenticated clients.

CREATE OR REPLACE FUNCTION public.schoolink_can_class(cid text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.classes c
    WHERE c.id = cid AND c.school_id = public.schoolink_school()
      AND (c.teacher_id = public.schoolink_uid() OR public.schoolink_role() IN ('admin','principal','it_admin'))
  ) OR EXISTS (
    SELECT 1 FROM public.enrollments e
    WHERE e.class_id = cid AND e.user_id = public.schoolink_uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.schoolink_can_student(sid text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT sid = public.schoolink_uid()
  OR public.schoolink_role() IN ('admin','principal','counselor','it_admin')
  OR EXISTS (
    SELECT 1 FROM public.parent_links pl
    WHERE pl.student_id = sid AND pl.parent_id = public.schoolink_uid() AND pl.status = 'verified'
  )
  OR EXISTS (
    SELECT 1 FROM public.enrollments e
    JOIN public.classes c ON c.id = e.class_id
    WHERE e.user_id = sid AND c.teacher_id = public.schoolink_uid() AND c.school_id = public.schoolink_school()
  );
$$;

REVOKE ALL ON FUNCTION public.schoolink_can_class(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.schoolink_can_student(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.schoolink_can_class(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.schoolink_can_student(text) TO authenticated;

DROP POLICY IF EXISTS schoolink_storage_read_school ON storage.objects;
DROP POLICY IF EXISTS schoolink_storage_read_class ON storage.objects;
DROP POLICY IF EXISTS schoolink_storage_read_portfolio ON storage.objects;
DROP POLICY IF EXISTS schoolink_storage_read_shared ON storage.objects;
DROP POLICY IF EXISTS schoolink_storage_write_school ON storage.objects;
DROP POLICY IF EXISTS schoolink_storage_write_class ON storage.objects;
DROP POLICY IF EXISTS schoolink_storage_write_portfolio ON storage.objects;

-- Read: private personal files and school-wide shared resources.
CREATE POLICY schoolink_storage_read_school ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'school-files'
  AND (storage.foldername(name))[1] = public.schoolink_school()
);

CREATE POLICY schoolink_storage_read_shared ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'shared-resources'
  AND (storage.foldername(name))[1] = public.schoolink_school()
);

-- Read: class files need membership or teaching access. Submission subfolders
-- are visible only to the submitting student, their class teachers and admins.
CREATE POLICY schoolink_storage_read_class ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'classroom-assignments'
  AND (storage.foldername(name))[1] = public.schoolink_school()
  AND public.schoolink_can_class((storage.foldername(name))[2])
  AND (
    COALESCE((storage.foldername(name))[3], '') <> 'submissions'
    OR (storage.foldername(name))[4] = public.schoolink_uid()
    OR public.schoolink_role() IN ('teacher','assistant','principal','admin','it_admin')
  )
);

-- Read: portfolio files need ownership, a verified parent link, teaching access or an admin role.
CREATE POLICY schoolink_storage_read_portfolio ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'student-portfolios'
  AND (storage.foldername(name))[1] = public.schoolink_school()
  AND public.schoolink_can_student((storage.foldername(name))[2])
);

-- Write: staff may add school files and shared resources for their own school.
CREATE POLICY schoolink_storage_write_school ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id IN ('school-files','shared-resources')
  AND (storage.foldername(name))[1] = public.schoolink_school()
  AND public.schoolink_role() IN ('teacher','assistant','substitute','principal','admin','counselor','it_admin','librarian')
);

-- Write: a class teacher or administrator may add class files.
CREATE POLICY schoolink_storage_write_class ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'classroom-assignments'
  AND (storage.foldername(name))[1] = public.schoolink_school()
  AND public.schoolink_can_class((storage.foldername(name))[2])
  AND public.schoolink_role() IN ('teacher','assistant','principal','admin')
);

-- Write: a student may add only to their own portfolio folder; staff may add to a student's folder.
CREATE POLICY schoolink_storage_write_portfolio ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'student-portfolios'
  AND (storage.foldername(name))[1] = public.schoolink_school()
  AND public.schoolink_can_student((storage.foldername(name))[2])
  AND (
    (storage.foldername(name))[2] = public.schoolink_uid()
    OR public.schoolink_role() IN ('teacher','counselor','principal','admin','it_admin')
  )
);
