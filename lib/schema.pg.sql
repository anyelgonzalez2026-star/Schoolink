-- Schoolink PostgreSQL schema (Supabase).
-- Converted from the SQLite V1 schema. Timestamps are timestamptz; ISO-8601 text
-- is accepted on insert and returned as ISO strings by the data layer.

CREATE TABLE IF NOT EXISTS districts (
  id text PRIMARY KEY, name text NOT NULL, country text NOT NULL DEFAULT 'United States',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS schools (
  id text PRIMARY KEY, district_id text, name text NOT NULL, city text, country text DEFAULT 'United States',
  timezone text DEFAULT 'America/New_York', grade_scale text DEFAULT 'A-F', invite_code text UNIQUE,
  storage_limit_mb integer DEFAULT 10240, primary_color text DEFAULT '#2563eb', verified integer DEFAULT 0,
  directory_id text, region text, school_type text, levels text, website text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS school_directory (
  id text PRIMARY KEY, name text NOT NULL, country text NOT NULL, country_code text NOT NULL,
  region text, city text NOT NULL, school_type text NOT NULL, levels text NOT NULL DEFAULT '',
  website text, source_name text, source_url text, source_id text, verified integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'published', created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS school_requests (
  id text PRIMARY KEY, user_id text NOT NULL, type text NOT NULL DEFAULT 'add', directory_id text,
  school_name text NOT NULL, country text, region text, city text, school_type text, levels text,
  website text, note text, status text NOT NULL DEFAULT 'pending', reviewed_by text, review_note text,
  created_school_id text, created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz
);
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY, auth_user_id uuid UNIQUE, email text UNIQUE NOT NULL, password_hash text NOT NULL DEFAULT '',
  name text NOT NULL, role text NOT NULL DEFAULT 'student', school_id text, district_id text, phone text,
  grade_level text, subjects text, grades_taught text, status text NOT NULL DEFAULT 'pending',
  avatar_color text DEFAULT '#2563eb', bio text, locale text DEFAULT 'en', theme text DEFAULT 'light',
  text_size integer DEFAULT 100, reduced_motion integer DEFAULT 0, oauth_provider text,
  preview_only boolean NOT NULL DEFAULT false,
  membership_status text NOT NULL DEFAULT 'verified', requested_school_id text,
  requested_school_name text, requested_at timestamptz, onboarded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), verified_at timestamptz
);
CREATE TABLE IF NOT EXISTS sessions (
  token text PRIMARY KEY, user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL, user_agent text
);
CREATE TABLE IF NOT EXISTS verification_requests (
  id text PRIMARY KEY, school_id text, user_id text NOT NULL, type text NOT NULL, payload text,
  status text NOT NULL DEFAULT 'pending', decided_by text, created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE TABLE IF NOT EXISTS parent_links (
  id text PRIMARY KEY, parent_id text NOT NULL, student_id text NOT NULL, status text NOT NULL DEFAULT 'pending',
  verified_by text, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(parent_id, student_id)
);
CREATE TABLE IF NOT EXISTS invites (
  id text PRIMARY KEY, school_id text NOT NULL, email text, role text NOT NULL, code text UNIQUE NOT NULL,
  created_by text, used_by text, used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS classes (
  id text PRIMARY KEY, school_id text NOT NULL, teacher_id text NOT NULL, name text NOT NULL, subject text,
  section text, room text, term text, period text, join_code text UNIQUE, color text DEFAULT '#2563eb',
  archived integer DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS enrollments (
  id text PRIMARY KEY, class_id text NOT NULL, user_id text NOT NULL, role text NOT NULL DEFAULT 'student',
  status text DEFAULT 'active', created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(class_id, user_id)
);
CREATE TABLE IF NOT EXISTS assignments (
  id text PRIMARY KEY, class_id text NOT NULL, school_id text NOT NULL, title text NOT NULL, instructions text,
  type text DEFAULT 'homework', points integer DEFAULT 100, due_at timestamptz, rubric text,
  status text DEFAULT 'published', allow_late integer DEFAULT 1, created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS submissions (
  id text PRIMARY KEY, assignment_id text NOT NULL, student_id text NOT NULL, content text,
  status text DEFAULT 'submitted', submitted_at timestamptz, grade double precision, feedback text,
  graded_by text, graded_at timestamptz, file_ids text, UNIQUE(assignment_id, student_id)
);
CREATE TABLE IF NOT EXISTS attendance (
  id text PRIMARY KEY, class_id text NOT NULL, student_id text NOT NULL, date date NOT NULL,
  status text NOT NULL DEFAULT 'present', note text, marked_by text,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(class_id, student_id, date)
);
CREATE TABLE IF NOT EXISTS docs (
  id text PRIMARY KEY, school_id text, owner_id text NOT NULL, title text NOT NULL, content text DEFAULT '',
  visibility text DEFAULT 'private', class_id text, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS doc_revisions (
  id text PRIMARY KEY, doc_id text NOT NULL, title text, content text, author_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS decks (
  id text PRIMARY KEY, school_id text, owner_id text NOT NULL, title text NOT NULL, theme text DEFAULT 'ocean',
  visibility text DEFAULT 'private', class_id text, created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS slides (
  id text PRIMARY KEY, deck_id text NOT NULL, position integer NOT NULL, title text, body text, notes text,
  layout text DEFAULT 'title-body', bg text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS folders (
  id text PRIMARY KEY, school_id text, owner_id text NOT NULL, name text NOT NULL, parent_id text,
  visibility text DEFAULT 'private', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS files (
  id text PRIMARY KEY, school_id text, owner_id text NOT NULL, folder_id text, name text NOT NULL, mime text,
  size integer DEFAULT 0, storage_key text, storage_bucket text NOT NULL DEFAULT 'school-files', visibility text DEFAULT 'private', class_id text,
  starred integer DEFAULT 0, deleted_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS file_versions (
  id text PRIMARY KEY, file_id text NOT NULL, storage_key text, storage_bucket text NOT NULL DEFAULT 'school-files', size integer, author_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS file_shares (
  id text PRIMARY KEY, file_id text NOT NULL, user_id text NOT NULL, permission text DEFAULT 'view',
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(file_id, user_id)
);
CREATE TABLE IF NOT EXISTS file_stars (
  file_id text NOT NULL, user_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(file_id, user_id)
);
CREATE TABLE IF NOT EXISTS threads (
  id text PRIMARY KEY, school_id text, subject text, type text DEFAULT 'direct', class_id text,
  created_by text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS thread_members (
  thread_id text NOT NULL, user_id text NOT NULL, last_read_at timestamptz, PRIMARY KEY(thread_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id text PRIMARY KEY, thread_id text NOT NULL, sender_id text NOT NULL, body text NOT NULL,
  flagged integer DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS notifications (
  id text PRIMARY KEY, user_id text NOT NULL, category text NOT NULL, title text NOT NULL, body text,
  link text, priority text DEFAULT 'normal', read_at timestamptz, archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS notification_prefs (
  user_id text PRIMARY KEY, email integer DEFAULT 0, push integer DEFAULT 0, browser integer DEFAULT 1,
  quiet_start text DEFAULT '21:00', quiet_end text DEFAULT '07:00', digest text DEFAULT 'daily',
  categories text
);
CREATE TABLE IF NOT EXISTS events (
  id text PRIMARY KEY, school_id text, class_id text, title text NOT NULL, description text,
  starts_at timestamptz NOT NULL, ends_at timestamptz, location text, type text DEFAULT 'event',
  audience text DEFAULT 'school', created_by text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS records (
  id text PRIMARY KEY, school_id text, app text NOT NULL, owner_id text NOT NULL, title text NOT NULL,
  subtitle text, body text, status text DEFAULT 'active', visibility text DEFAULT 'school',
  meta text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS record_responses (
  id text PRIMARY KEY, record_id text NOT NULL, user_id text, data text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS study_sets (
  id text PRIMARY KEY, school_id text, owner_id text NOT NULL, title text NOT NULL, subject text,
  description text, visibility text DEFAULT 'private', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cards (
  id text PRIMARY KEY, set_id text NOT NULL, front text NOT NULL, back text NOT NULL, position integer DEFAULT 0,
  ease double precision DEFAULT 2.5, interval_days integer DEFAULT 0, reps integer DEFAULT 0,
  lapses integer DEFAULT 0, due_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS card_reviews (
  id text PRIMARY KEY, card_id text NOT NULL, user_id text NOT NULL, rating integer,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS quizzes (
  id text PRIMARY KEY, school_id text, class_id text, owner_id text NOT NULL, title text NOT NULL,
  description text, mode text DEFAULT 'assess', time_limit_min integer, status text DEFAULT 'published',
  settings text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS questions (
  id text PRIMARY KEY, quiz_id text NOT NULL, position integer NOT NULL, type text DEFAULT 'mcq',
  prompt text NOT NULL, options text, answer text, points integer DEFAULT 1, explanation text
);
CREATE TABLE IF NOT EXISTS attempts (
  id text PRIMARY KEY, quiz_id text NOT NULL, user_id text NOT NULL, answers text, score double precision,
  max_score double precision, status text DEFAULT 'submitted', started_at timestamptz, submitted_at timestamptz
);
CREATE TABLE IF NOT EXISTS play_rooms (
  id text PRIMARY KEY, quiz_id text NOT NULL, host_id text NOT NULL, code text UNIQUE NOT NULL,
  status text DEFAULT 'lobby', started_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS play_players (
  id text PRIMARY KEY, room_id text NOT NULL, user_id text NOT NULL, score integer DEFAULT 0,
  joined_at timestamptz NOT NULL DEFAULT now(), UNIQUE(room_id, user_id)
);
CREATE TABLE IF NOT EXISTS play_answers (
  id text PRIMARY KEY, room_id text NOT NULL, question_id text NOT NULL, user_id text NOT NULL,
  answer text, correct integer DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(room_id, question_id, user_id)
);
CREATE TABLE IF NOT EXISTS courses (
  id text PRIMARY KEY, school_id text, owner_id text NOT NULL, title text NOT NULL, description text,
  subject text, level text, published integer DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lessons (
  id text PRIMARY KEY, course_id text NOT NULL, position integer NOT NULL, title text NOT NULL,
  content text, points integer DEFAULT 10, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lesson_progress (
  id text PRIMARY KEY, lesson_id text NOT NULL, user_id text NOT NULL, status text DEFAULT 'completed',
  score double precision, updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(lesson_id, user_id)
);
CREATE TABLE IF NOT EXISTS books (
  id text PRIMARY KEY, school_id text, title text NOT NULL, author text, isbn text, genre text,
  description text, copies integer DEFAULT 1, cover text DEFAULT '#2563eb', digital integer DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS loans (
  id text PRIMARY KEY, book_id text NOT NULL, user_id text NOT NULL, borrowed_at timestamptz, due_at timestamptz,
  returned_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS reading_progress (
  id text PRIMARY KEY, book_id text NOT NULL, user_id text NOT NULL, page integer DEFAULT 0, total integer DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(book_id, user_id)
);
CREATE TABLE IF NOT EXISTS agents (
  id text PRIMARY KEY, school_id text, owner_id text, name text NOT NULL, description text, instructions text,
  tools text, autonomy text DEFAULT 'guided', memory text, visibility text DEFAULT 'private',
  status text DEFAULT 'active', min_age integer DEFAULT 0, system integer DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_runs (
  id text PRIMARY KEY, agent_id text NOT NULL, user_id text NOT NULL, goal text NOT NULL, plan text,
  status text DEFAULT 'running', result text, approval_status text DEFAULT 'not_required', approved_by text,
  created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE TABLE IF NOT EXISTS agent_steps (
  id text PRIMARY KEY, run_id text NOT NULL, position integer NOT NULL, tool text NOT NULL, input text,
  output text, status text DEFAULT 'done', created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_memory (
  id text PRIMARY KEY, agent_id text NOT NULL, user_id text NOT NULL, title text NOT NULL, value text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS marketplace_items (
  id text PRIMARY KEY, school_id text, owner_id text NOT NULL, title text NOT NULL, type text,
  description text, content text, status text DEFAULT 'pending', version text DEFAULT '1.0',
  downloads integer DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS audit_logs (
  id text PRIMARY KEY, school_id text, actor_id text, action text NOT NULL, target text, meta text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS registry (
  id text PRIMARY KEY, category text NOT NULL, topic text NOT NULL, verb text NOT NULL, title text NOT NULL,
  description text, roles text DEFAULT 'Role-dependent', status text DEFAULT 'Planned', evidence text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app_meta (key text PRIMARY KEY, value text);
CREATE TABLE IF NOT EXISTS live_presence (
  class_id text NOT NULL, user_id text NOT NULL, school_id text NOT NULL,
  hand_raised integer NOT NULL DEFAULT 0, last_seen timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (class_id, user_id)
);
ALTER TABLE live_presence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON live_presence FROM anon, authenticated;

CREATE INDEX IF NOT EXISTS idx_users_school ON users(school_id);
CREATE INDEX IF NOT EXISTS idx_users_auth ON users(auth_user_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_class ON enrollments(class_id);
CREATE INDEX IF NOT EXISTS idx_assignments_class ON assignments(class_id);
CREATE INDEX IF NOT EXISTS idx_submissions_assignment ON submissions(assignment_id);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);
CREATE INDEX IF NOT EXISTS idx_files_owner ON files(owner_id);
CREATE INDEX IF NOT EXISTS idx_records_app ON records(app, school_id);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id);
CREATE INDEX IF NOT EXISTS idx_audit_school ON audit_logs(school_id, created_at);
CREATE INDEX IF NOT EXISTS idx_registry_status ON registry(status);
CREATE INDEX IF NOT EXISTS idx_registry_category ON registry(category);
CREATE INDEX IF NOT EXISTS idx_live_presence_class ON live_presence(class_id, last_seen);
CREATE INDEX IF NOT EXISTS idx_users_membership ON users(membership_status, school_id);
CREATE INDEX IF NOT EXISTS idx_schools_directory ON schools(directory_id);
CREATE INDEX IF NOT EXISTS idx_school_directory_name ON school_directory(lower(name));
CREATE INDEX IF NOT EXISTS idx_school_directory_country ON school_directory(country_code, region, city);
CREATE INDEX IF NOT EXISTS idx_school_directory_type ON school_directory(school_type);
CREATE INDEX IF NOT EXISTS idx_school_directory_status ON school_directory(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_school_directory_unique ON school_directory(lower(name), lower(city), country_code);
CREATE INDEX IF NOT EXISTS idx_school_requests_status ON school_requests(status, created_at);
