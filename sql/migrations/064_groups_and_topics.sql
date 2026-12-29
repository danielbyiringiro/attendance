-- ============================================================================
-- 064 — groups, topics, and what a roster can say about a student
--
-- The group builder was a separate PHP app with one class, one set of rules,
-- and a sign-in that trusted whatever student ID was typed. This brings it in:
-- per class, as many groupings as a class needs ("Project 1", "Lab pairs"),
-- each with its own rules, and topics for groups to take.
--
-- WHAT A ROSTER CAN NOW CARRY
--
-- students.email, students.gender and students.country, all optional, all only
-- ever filled in from a file that has them, by staff, or — gender and country —
-- by the student when a grouping asks and they choose to answer. A missing value is filled; an
-- existing one is never overwritten by an upload — the same rule names have
-- followed since 007, for the same reason: one class's stale spreadsheet must
-- not change a student for every other class.
--
-- enrolments.attributes holds anything else the file had that the class wants
-- to group by — programme, country, year — as text keyed by the column's
-- name. Per enrolment, not per student: what a column means is the class's
-- business, and two classes can call different things "Track".
--
-- RULES ARE DATA
--
-- The prototype hard-coded its rules: F/M gender, "at least 2 countries",
-- one programme column. Here a grouping holds a list of rules over any
-- attribute ("gender" and "country" are the student's own; anything else is a
-- key in attributes):
--
--   {"kind": "max_same",     "attribute": "programme", "count": 2}
--   {"kind": "min_distinct", "attribute": "country",   "count": 2}
--   {"kind": "min_value",    "attribute": "gender", "value": "Female", "count": 1}
--   {"kind": "max_value",    "attribute": "gender", "value": "Male",   "count": 3}
--
-- plus "strict" (default true) and "weight" (used only by auto-assign, in
-- the browser). A strict rule refuses a student's own join; a rule that is not
-- strict only guides auto-assign. Values compare case- and space-insensitively.
--
-- WHAT A STUDENT IS TOLD
--
-- Names, and nothing else, about anybody but themselves. A join that would
-- break a rule is refused with "full" or "rules" and no more: saying "this
-- group needs a female" tells a student the gender of everyone in it. The
-- server enforces gender balance so that students, who mostly do not know each
-- other, do not have to.
--
-- WHO A STUDENT IS
--
-- Students have no accounts. Check-in proves presence with a PIN; nothing
-- proves identity. Group actions ask for the student ID and a word of the
-- student's name as it is on the class list. That stops a mistyped ID from
-- moving somebody else, and it stops casual mischief. It does not stop a
-- classmate who knows both, and the migration does not pretend it does:
-- staff can lock groups, and every membership says when it was made.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. What a roster can say
-- ----------------------------------------------------------------------------

ALTER TABLE public.students ADD COLUMN IF NOT EXISTS email  text;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS gender text;
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS country text;
ALTER TABLE public.enrolments
  ADD COLUMN IF NOT EXISTS attributes jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.enrolments DROP CONSTRAINT IF EXISTS enrolments_attributes_object;
ALTER TABLE public.enrolments ADD CONSTRAINT enrolments_attributes_object
  CHECK (jsonb_typeof(attributes) = 'object');

COMMENT ON COLUMN public.students.email IS
  '064. Optional, from an uploaded roster that has it. Never shown to students.';
COMMENT ON COLUMN public.students.gender IS
  '064. Optional: from a roster, from staff, or offered by the student (who '
  'may decline). Never shown to other students.';
COMMENT ON COLUMN public.students.country IS
  '064. Optional: from a roster, from staff, or offered by the student (who '
  'may decline). For country-diversity rules. Never shown to other students.';
COMMENT ON COLUMN public.enrolments.attributes IS
  '064. Extra roster columns this class groups by, as {"column name": "value"}.';

/*
 * The few spellings of the two common answers, folded together so that a
 * rule for "Female" counts "F" and "female". Anything else is kept as
 * written, trimmed: the platform does not decide what genders there are.
 */
CREATE OR REPLACE FUNCTION public.normalize_gender(p text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $fn$
  SELECT CASE
    WHEN NULLIF(btrim(COALESCE(p, '')), '') IS NULL THEN NULL
    WHEN lower(btrim(p)) IN ('f', 'female', 'woman', 'girl') THEN 'Female'
    WHEN lower(btrim(p)) IN ('m', 'male', 'man', 'boy') THEN 'Male'
    ELSE left(btrim(p), 40)
  END;
$fn$;

/*
 * The usual other names for a few countries, folded to one, so that "USA" and
 * "United States" count as the same country in a diversity rule. Anything else
 * is kept as written, trimmed.
 */
CREATE OR REPLACE FUNCTION public.normalize_country(p text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $fn$
  SELECT CASE
    WHEN NULLIF(btrim(COALESCE(p, '')), '') IS NULL THEN NULL
    WHEN regexp_replace(lower(p), '[^a-z]', '', 'g')
         IN ('usa', 'us', 'unitedstates', 'unitedstatesofamerica', 'america') THEN 'United States'
    WHEN regexp_replace(lower(p), '[^a-z]', '', 'g')
         IN ('uk', 'unitedkingdom', 'greatbritain', 'britain', 'england', 'scotland', 'wales') THEN 'United Kingdom'
    WHEN regexp_replace(lower(p), '[^a-z]', '', 'g')
         IN ('cotedivoire', 'ivorycoast') THEN 'Ivory Coast'
    WHEN regexp_replace(lower(p), '[^a-z]', '', 'g') IN ('drc', 'drcongo') THEN 'Democratic Republic of the Congo'
    WHEN regexp_replace(lower(p), '[^a-z]', '', 'g') = 'turkey' THEN 'Türkiye'
    ELSE left(btrim(p), 60)
  END;
$fn$;

/*
 * The second half of an upload: whatever the file had beyond ID and name.
 *
 * A separate call rather than more of upsert_enrolments, which is 160 lines
 * that every check-in depends on and has its own dry run. This runs after it,
 * for students it has just enrolled, and touches nothing else.
 */
CREATE OR REPLACE FUNCTION public.save_roster_details(p_cohort_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_class   uuid;
  r         jsonb;
  v_sid     text;
  v_email   text;
  v_gender  text;
  v_country text;
  v_attrs   jsonb;
  n_email   integer := 0;
  n_gender  integer := 0;
  n_country integer := 0;
  n_attrs   integer := 0;
  n_rows    integer;
BEGIN
  SELECT class_id INTO v_class FROM public.cohorts WHERE id = p_cohort_id;
  IF v_class IS NULL OR NOT public.can_manage_class(v_class) THEN
    RAISE EXCEPTION 'you do not manage that class' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'rows must be a list' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_sid := btrim(COALESCE(r ->> 'student_id', ''));
    CONTINUE WHEN v_sid = '';
    -- Only somebody in this class. An upload cannot reach anyone else.
    CONTINUE WHEN NOT EXISTS (
      SELECT 1 FROM public.enrolments
      WHERE class_id = v_class AND student_id = v_sid);

    v_email := lower(NULLIF(btrim(COALESCE(r ->> 'email', '')), ''));
    IF v_email IS NOT NULL AND v_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      UPDATE public.students SET email = v_email
      WHERE student_id = v_sid AND email IS NULL;
      GET DIAGNOSTICS n_rows = ROW_COUNT;
      n_email := n_email + n_rows;
    END IF;

    v_gender := public.normalize_gender(r ->> 'gender');
    IF v_gender IS NOT NULL THEN
      UPDATE public.students SET gender = v_gender
      WHERE student_id = v_sid AND gender IS NULL;
      GET DIAGNOSTICS n_rows = ROW_COUNT;
      n_gender := n_gender + n_rows;
    END IF;

    v_country := public.normalize_country(r ->> 'country');
    IF v_country IS NOT NULL THEN
      UPDATE public.students SET country = v_country
      WHERE student_id = v_sid AND country IS NULL;
      GET DIAGNOSTICS n_rows = ROW_COUNT;
      n_country := n_country + n_rows;
    END IF;

    -- Attributes are the class's own, so the latest file for the class wins —
    -- but only for the columns it has, and only where it has a value.
    IF jsonb_typeof(r -> 'attributes') = 'object' THEN
      SELECT COALESCE(jsonb_object_agg(left(btrim(key), 60), left(btrim(value), 200)), '{}'::jsonb)
      INTO v_attrs
      FROM jsonb_each_text(r -> 'attributes')
      WHERE btrim(key) <> '' AND btrim(COALESCE(value, '')) <> ''
        AND lower(btrim(key)) NOT IN ('gender', 'country');  -- their own columns
      IF v_attrs <> '{}'::jsonb THEN
        UPDATE public.enrolments SET attributes = attributes || v_attrs
        WHERE class_id = v_class AND student_id = v_sid;
        n_attrs := n_attrs + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('emails', n_email, 'genders', n_gender,
                            'countries', n_country, 'attributes', n_attrs);
END;
$fn$;

REVOKE ALL ON FUNCTION public.save_roster_details(uuid, jsonb) FROM public;
GRANT EXECUTE ON FUNCTION public.save_roster_details(uuid, jsonb) TO authenticated;

/*
 * Staff correcting one student: their gender, country and email, and this class's
 * attributes for them. Unlike an upload, this overwrites — a person typed it.
 * An empty string clears; null leaves a field alone.
 */
CREATE OR REPLACE FUNCTION public.staff_set_student_profile(
  p_class_id   uuid,
  p_student_id text,
  p_gender     text,
  p_country    text,
  p_email      text,
  p_attributes jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  IF NOT public.can_manage_class(p_class_id) THEN
    RAISE EXCEPTION 'you do not manage that class' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.enrolments
                 WHERE class_id = p_class_id AND student_id = p_student_id) THEN
    RAISE EXCEPTION 'that student is not in this class' USING ERRCODE = 'no_data_found';
  END IF;

  IF p_gender IS NOT NULL THEN
    UPDATE public.students SET gender = public.normalize_gender(p_gender)
    WHERE student_id = p_student_id;
  END IF;
  IF p_country IS NOT NULL THEN
    UPDATE public.students SET country = public.normalize_country(p_country)
    WHERE student_id = p_student_id;
  END IF;
  IF p_email IS NOT NULL THEN
    IF btrim(p_email) <> '' AND btrim(p_email) !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
      RAISE EXCEPTION 'that is not an email address' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    UPDATE public.students SET email = lower(NULLIF(btrim(p_email), ''))
    WHERE student_id = p_student_id;
  END IF;
  IF p_attributes IS NOT NULL THEN
    IF jsonb_typeof(p_attributes) <> 'object' THEN
      RAISE EXCEPTION 'attributes must be an object' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    UPDATE public.enrolments
    SET attributes = (
      SELECT COALESCE(jsonb_object_agg(left(btrim(key), 60), left(btrim(value), 200)), '{}'::jsonb)
      FROM jsonb_each_text(p_attributes)
      WHERE btrim(key) <> '' AND btrim(COALESCE(value, '')) <> ''
        AND lower(btrim(key)) NOT IN ('gender', 'country'))
    WHERE class_id = p_class_id AND student_id = p_student_id;
  END IF;
END;
$fn$;

REVOKE ALL ON FUNCTION public.staff_set_student_profile(uuid, text, text, text, text, jsonb) FROM public;
GRANT EXECUTE ON FUNCTION public.staff_set_student_profile(uuid, text, text, text, text, jsonb) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. The tables
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.group_sets (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  class_id             uuid NOT NULL REFERENCES public.classes(id) ON DELETE CASCADE,
  name                 text NOT NULL,
  description          text,
  min_size             integer NOT NULL DEFAULT 3,
  max_size             integer NOT NULL DEFAULT 5,
  -- self: students start and join groups, staff auto-assign the rest.
  -- staff: only staff place students; students just see where they are.
  formation_mode       text NOT NULL DEFAULT 'self',
  -- Whether students see this grouping at all. Off while it is being set up.
  is_visible           boolean NOT NULL DEFAULT false,
  -- Whether students can start, join and leave groups right now.
  is_open              boolean NOT NULL DEFAULT false,
  allow_leave          boolean NOT NULL DEFAULT true,
  -- Offer the gender question to students the roster had no gender for.
  -- Offered, never required: a student can always skip it.
  ask_gender           boolean NOT NULL DEFAULT false,
  gender_options       text[] NOT NULL DEFAULT ARRAY['Female', 'Male'],
  -- The same, for country of origin, for country-diversity rules.
  ask_country          boolean NOT NULL DEFAULT false,
  country_options      text[] NOT NULL DEFAULT ARRAY[
    'Afghanistan',
    'Albania',
    'Algeria',
    'Andorra',
    'Angola',
    'Antigua and Barbuda',
    'Argentina',
    'Armenia',
    'Australia',
    'Austria',
    'Azerbaijan',
    'Bahamas',
    'Bahrain',
    'Bangladesh',
    'Barbados',
    'Belarus',
    'Belgium',
    'Belize',
    'Benin',
    'Bhutan',
    'Bolivia',
    'Bosnia and Herzegovina',
    'Botswana',
    'Brazil',
    'Brunei',
    'Bulgaria',
    'Burkina Faso',
    'Burundi',
    'Cabo Verde',
    'Cambodia',
    'Cameroon',
    'Canada',
    'Central African Republic',
    'Chad',
    'Chile',
    'China',
    'Colombia',
    'Comoros',
    'Congo',
    'Costa Rica',
    'Croatia',
    'Cuba',
    'Cyprus',
    'Czechia',
    'Democratic Republic of the Congo',
    'Denmark',
    'Djibouti',
    'Dominica',
    'Dominican Republic',
    'Ecuador',
    'Egypt',
    'El Salvador',
    'Equatorial Guinea',
    'Eritrea',
    'Estonia',
    'Eswatini',
    'Ethiopia',
    'Fiji',
    'Finland',
    'France',
    'Gabon',
    'Gambia',
    'Georgia',
    'Germany',
    'Ghana',
    'Greece',
    'Grenada',
    'Guatemala',
    'Guinea',
    'Guinea-Bissau',
    'Guyana',
    'Haiti',
    'Honduras',
    'Hungary',
    'Iceland',
    'India',
    'Indonesia',
    'Iran',
    'Iraq',
    'Ireland',
    'Israel',
    'Italy',
    'Ivory Coast',
    'Jamaica',
    'Japan',
    'Jordan',
    'Kazakhstan',
    'Kenya',
    'Kiribati',
    'Kuwait',
    'Kyrgyzstan',
    'Laos',
    'Latvia',
    'Lebanon',
    'Lesotho',
    'Liberia',
    'Libya',
    'Liechtenstein',
    'Lithuania',
    'Luxembourg',
    'Madagascar',
    'Malawi',
    'Malaysia',
    'Maldives',
    'Mali',
    'Malta',
    'Marshall Islands',
    'Mauritania',
    'Mauritius',
    'Mexico',
    'Micronesia',
    'Moldova',
    'Monaco',
    'Mongolia',
    'Montenegro',
    'Morocco',
    'Mozambique',
    'Myanmar',
    'Namibia',
    'Nauru',
    'Nepal',
    'Netherlands',
    'New Zealand',
    'Nicaragua',
    'Niger',
    'Nigeria',
    'North Korea',
    'North Macedonia',
    'Norway',
    'Oman',
    'Pakistan',
    'Palau',
    'Palestine',
    'Panama',
    'Papua New Guinea',
    'Paraguay',
    'Peru',
    'Philippines',
    'Poland',
    'Portugal',
    'Qatar',
    'Romania',
    'Russia',
    'Rwanda',
    'Saint Kitts and Nevis',
    'Saint Lucia',
    'Saint Vincent and the Grenadines',
    'Samoa',
    'San Marino',
    'São Tomé and Príncipe',
    'Saudi Arabia',
    'Senegal',
    'Serbia',
    'Seychelles',
    'Sierra Leone',
    'Singapore',
    'Slovakia',
    'Slovenia',
    'Solomon Islands',
    'Somalia',
    'South Africa',
    'South Korea',
    'South Sudan',
    'Spain',
    'Sri Lanka',
    'Sudan',
    'Suriname',
    'Sweden',
    'Switzerland',
    'Syria',
    'Taiwan',
    'Tajikistan',
    'Tanzania',
    'Thailand',
    'Timor-Leste',
    'Togo',
    'Tonga',
    'Trinidad and Tobago',
    'Tunisia',
    'Türkiye',
    'Turkmenistan',
    'Tuvalu',
    'Uganda',
    'Ukraine',
    'United Arab Emirates',
    'United Kingdom',
    'United States',
    'Uruguay',
    'Uzbekistan',
    'Vanuatu',
    'Vatican City',
    'Venezuela',
    'Vietnam',
    'Yemen',
    'Zambia',
    'Zimbabwe',
    'Other'
  ],
  group_prefix         text NOT NULL DEFAULT 'Group',
  rules                jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- none | choose (first come, up to a cap) | rank (groups rank, staff run the
  -- assignment) | staff (staff assign, by hand or at random)
  topic_mode           text NOT NULL DEFAULT 'none',
  topics_open          boolean NOT NULL DEFAULT false,
  max_groups_per_topic integer,
  rank_count           integer NOT NULL DEFAULT 3,
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid DEFAULT public.current_staff_id()
                         REFERENCES public.staff(id) ON DELETE SET NULL,

  CONSTRAINT group_sets_name_sane      CHECK (btrim(name) <> '' AND length(name) <= 80),
  CONSTRAINT group_sets_sizes_sane     CHECK (min_size >= 1 AND max_size >= min_size AND max_size <= 50),
  CONSTRAINT group_sets_mode_known     CHECK (formation_mode IN ('self', 'staff')),
  CONSTRAINT group_sets_topic_mode     CHECK (topic_mode IN ('none', 'choose', 'rank', 'staff')),
  CONSTRAINT group_sets_rules_list     CHECK (jsonb_typeof(rules) = 'array'),
  CONSTRAINT group_sets_prefix_sane    CHECK (btrim(group_prefix) <> '' AND length(group_prefix) <= 40),
  CONSTRAINT group_sets_topic_cap      CHECK (max_groups_per_topic IS NULL OR max_groups_per_topic >= 1),
  CONSTRAINT group_sets_rank_count     CHECK (rank_count BETWEEN 1 AND 10),
  CONSTRAINT group_sets_genders_listed CHECK (cardinality(gender_options) BETWEEN 1 AND 12),
  CONSTRAINT group_sets_countries_listed CHECK (cardinality(country_options) BETWEEN 1 AND 400)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_group_sets_class_name
  ON public.group_sets (class_id, lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.group_topics (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  set_id      uuid NOT NULL REFERENCES public.group_sets(id) ON DELETE CASCADE,
  title       text NOT NULL,
  description text,
  -- Overrides the grouping's max_groups_per_topic for this one topic.
  max_groups  integer,
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT group_topics_title_sane CHECK (btrim(title) <> '' AND length(title) <= 120),
  CONSTRAINT group_topics_desc_sane  CHECK (description IS NULL OR length(description) <= 4000),
  CONSTRAINT group_topics_cap        CHECK (max_groups IS NULL OR max_groups >= 1),
  CONSTRAINT group_topics_id_set     UNIQUE (id, set_id)
);

CREATE INDEX IF NOT EXISTS idx_group_topics_set ON public.group_topics (set_id, position);

CREATE TABLE IF NOT EXISTS public.groups (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  set_id             uuid NOT NULL REFERENCES public.group_sets(id) ON DELETE CASCADE,
  name               text NOT NULL,
  locked             boolean NOT NULL DEFAULT false,
  topic_id           uuid,
  -- The student who started it, or null for staff and auto-assign.
  created_by_student text,
  created_at         timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT groups_name_sane CHECK (btrim(name) <> '' AND length(name) <= 60),
  CONSTRAINT groups_id_set    UNIQUE (id, set_id),
  -- A topic of this grouping and no other. Deleting the topic frees the group.
  CONSTRAINT groups_topic_fk  FOREIGN KEY (topic_id, set_id)
    REFERENCES public.group_topics (id, set_id) ON DELETE SET NULL (topic_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_groups_set_name
  ON public.groups (set_id, lower(btrim(name)));
CREATE INDEX IF NOT EXISTS idx_groups_topic ON public.groups (topic_id) WHERE topic_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.group_members (
  set_id      uuid NOT NULL,
  group_id    uuid NOT NULL,
  student_id  text NOT NULL REFERENCES public.students(student_id)
                ON DELETE CASCADE ON UPDATE CASCADE,
  -- Placed by auto-assign rather than chosen. A later auto-assign may move
  -- these; it never moves somebody who chose their group or was put there by
  -- hand.
  auto_placed boolean NOT NULL DEFAULT false,
  joined_at   timestamptz NOT NULL DEFAULT now(),

  -- One group per grouping per student.
  PRIMARY KEY (set_id, student_id),
  CONSTRAINT group_members_group_fk FOREIGN KEY (group_id, set_id)
    REFERENCES public.groups (id, set_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_group_members_group ON public.group_members (group_id);

CREATE TABLE IF NOT EXISTS public.group_topic_choices (
  group_id uuid NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  topic_id uuid NOT NULL REFERENCES public.group_topics(id) ON DELETE CASCADE,
  rank     integer NOT NULL,
  PRIMARY KEY (group_id, rank),
  CONSTRAINT group_topic_choices_once UNIQUE (group_id, topic_id),
  CONSTRAINT group_topic_choices_rank CHECK (rank BETWEEN 1 AND 10)
);

/*
 * A member must be enrolled in the grouping's class, and not dropped.
 *
 * Every write path — staff tables, auto-assign, student joins — goes through
 * this table, so the check lives on it rather than in each of them.
 */
CREATE OR REPLACE FUNCTION public.group_member_enrolled()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.group_sets gs
    JOIN public.enrolments e ON e.class_id = gs.class_id
    WHERE gs.id = NEW.set_id
      AND e.student_id = NEW.student_id
      AND e.dropped_on IS NULL
  ) THEN
    RAISE EXCEPTION 'student % is not enrolled in this class', NEW.student_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_group_member_enrolled ON public.group_members;
CREATE TRIGGER trg_group_member_enrolled
  BEFORE INSERT OR UPDATE OF student_id, set_id ON public.group_members
  FOR EACH ROW EXECUTE FUNCTION public.group_member_enrolled();

-- ----------------------------------------------------------------------------
-- 3. Who can see and change them
--
-- Staff on the class, through RLS, for everything. Students never read these
-- tables: they go through the functions in section 5, which return names and
-- nothing else.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.group_set_class(p_set_id uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT class_id FROM public.group_sets WHERE id = p_set_id;
$fn$;

ALTER TABLE public.group_sets          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_topics        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_members       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_topic_choices ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.group_sets, public.group_topics, public.groups,
              public.group_members, public.group_topic_choices FROM anon;

DROP POLICY IF EXISTS group_sets_staff ON public.group_sets;
CREATE POLICY group_sets_staff ON public.group_sets
  FOR ALL TO authenticated
  USING (public.can_access_class(class_id))
  WITH CHECK (public.can_access_class(class_id));

DROP POLICY IF EXISTS group_topics_staff ON public.group_topics;
CREATE POLICY group_topics_staff ON public.group_topics
  FOR ALL TO authenticated
  USING (public.can_access_class(public.group_set_class(set_id)))
  WITH CHECK (public.can_access_class(public.group_set_class(set_id)));

DROP POLICY IF EXISTS groups_staff ON public.groups;
CREATE POLICY groups_staff ON public.groups
  FOR ALL TO authenticated
  USING (public.can_access_class(public.group_set_class(set_id)))
  WITH CHECK (public.can_access_class(public.group_set_class(set_id)));

DROP POLICY IF EXISTS group_members_staff ON public.group_members;
CREATE POLICY group_members_staff ON public.group_members
  FOR ALL TO authenticated
  USING (public.can_access_class(public.group_set_class(set_id)))
  WITH CHECK (public.can_access_class(public.group_set_class(set_id)));

DROP POLICY IF EXISTS group_topic_choices_staff ON public.group_topic_choices;
CREATE POLICY group_topic_choices_staff ON public.group_topic_choices
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.groups g
                 WHERE g.id = group_id
                   AND public.can_access_class(public.group_set_class(g.set_id))))
  WITH CHECK (EXISTS (SELECT 1 FROM public.groups g
                      WHERE g.id = group_id
                        AND public.can_access_class(public.group_set_class(g.set_id))));

-- A pause (055) holds these still too: they are part of the term's record.
DO $attach$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'group_sets', 'group_topics', 'groups', 'group_members', 'group_topic_choices'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_paused ON public.%I', t, t);
    EXECUTE format(
      'CREATE TRIGGER trg_%s_paused '
      'BEFORE INSERT OR UPDATE OR DELETE ON public.%I '
      'FOR EACH STATEMENT EXECUTE FUNCTION public.refuse_when_paused()',
      t, t);
  END LOOP;
END;
$attach$;

-- ----------------------------------------------------------------------------
-- 4. The rules
-- ----------------------------------------------------------------------------

/* What the rules know about one student in one class. */
CREATE OR REPLACE FUNCTION public.group_member_profile(p_class_id uuid, p_student_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT COALESCE(e.attributes, '{}'::jsonb)
         || jsonb_build_object('gender', s.gender, 'country', s.country)
  FROM public.students s
  LEFT JOIN public.enrolments e
    ON e.student_id = s.student_id AND e.class_id = p_class_id
  WHERE s.student_id = p_student_id;
$fn$;

/* One attribute, folded for comparison. Blank is null, and null matches nothing. */
CREATE OR REPLACE FUNCTION public.group_attr(p_profile jsonb, p_attribute text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $fn$
  SELECT NULLIF(lower(btrim(COALESCE(p_profile ->> p_attribute, ''))), '');
$fn$;

/*
 * Would this student joining this group (null: starting a new one) break a
 * strict rule? 'full', 'rules', or null for "go ahead".
 *
 * Two checks, as in the prototype. Limits are checked on the group as it would
 * be. Minimums cannot be broken by one join, but they can be made impossible:
 * a group of five that must hold a woman cannot take a fifth man. So the
 * places still missing, per attribute, are compared with the seats left.
 */
CREATE OR REPLACE FUNCTION public.group_refusal(
  p_set_id     uuid,
  p_group_id   uuid,
  p_student_id text
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  s         public.group_sets%ROWTYPE;
  v_cand    jsonb;
  v_all     jsonb[];
  v_n       integer;
  v_slots   integer;
  rule      jsonb;
  v_attr    text;
  v_value   text;
  v_count   integer;
  v_have    integer;
  v_need    jsonb := '{}'::jsonb;   -- attribute -> seats its minimums still need
  v_most    integer := 0;
BEGIN
  SELECT * INTO s FROM public.group_sets WHERE id = p_set_id;
  v_cand := public.group_member_profile(s.class_id, p_student_id);

  SELECT COALESCE(array_agg(public.group_member_profile(s.class_id, m.student_id)), '{}')
  INTO v_all
  FROM public.group_members m
  WHERE p_group_id IS NOT NULL
    AND m.group_id = p_group_id
    AND m.student_id <> p_student_id;
  v_all := v_all || v_cand;

  v_n := cardinality(v_all);
  IF v_n > s.max_size THEN
    RETURN 'full';
  END IF;
  v_slots := s.max_size - v_n;

  FOR rule IN SELECT * FROM jsonb_array_elements(s.rules) LOOP
    CONTINUE WHEN COALESCE((rule ->> 'strict')::boolean, true) IS NOT TRUE;
    v_attr  := rule ->> 'attribute';
    v_count := (rule ->> 'count')::integer;
    CONTINUE WHEN v_attr IS NULL OR v_count IS NULL;
    v_value := NULLIF(lower(btrim(COALESCE(rule ->> 'value', ''))), '');

    CASE rule ->> 'kind'
      WHEN 'max_same' THEN
        v_value := public.group_attr(v_cand, v_attr);
        CONTINUE WHEN v_value IS NULL;
        SELECT count(*) INTO v_have FROM unnest(v_all) p
        WHERE public.group_attr(p, v_attr) = v_value;
        IF v_have > v_count THEN RETURN 'rules'; END IF;

      WHEN 'max_value' THEN
        CONTINUE WHEN v_value IS NULL
                   OR public.group_attr(v_cand, v_attr) IS DISTINCT FROM v_value;
        SELECT count(*) INTO v_have FROM unnest(v_all) p
        WHERE public.group_attr(p, v_attr) = v_value;
        IF v_have > v_count THEN RETURN 'rules'; END IF;

      WHEN 'min_value' THEN
        CONTINUE WHEN v_value IS NULL;
        SELECT count(*) INTO v_have FROM unnest(v_all) p
        WHERE public.group_attr(p, v_attr) = v_value;
        -- Minimums on one attribute add up: one woman and one man is two seats.
        v_need := jsonb_set(v_need, ARRAY['v:' || v_attr],
          to_jsonb(COALESCE((v_need ->> ('v:' || v_attr))::integer, 0)
                   + greatest(0, v_count - v_have)));

      WHEN 'min_distinct' THEN
        SELECT count(DISTINCT public.group_attr(p, v_attr)) INTO v_have
        FROM unnest(v_all) p
        WHERE public.group_attr(p, v_attr) IS NOT NULL;
        v_need := jsonb_set(v_need, ARRAY['d:' || v_attr],
          to_jsonb(greatest(COALESCE((v_need ->> ('d:' || v_attr))::integer, 0),
                            greatest(0, v_count - v_have))));
      ELSE
        NULL;  -- a rule this version does not know refuses nothing
    END CASE;
  END LOOP;

  -- Different attributes can be met by the same person, so the largest
  -- shortfall is what has to fit, not their sum.
  SELECT COALESCE(max(value::integer), 0) INTO v_most FROM jsonb_each_text(v_need);
  IF v_most > v_slots THEN
    RETURN 'rules';
  END IF;
  RETURN NULL;
END;
$fn$;

REVOKE ALL ON FUNCTION public.group_refusal(uuid, uuid, text) FROM public;

/* "Group 7": one past the highest number already used with this prefix. */
CREATE OR REPLACE FUNCTION public.next_group_name(p_set_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT gs.group_prefix || ' ' || (COALESCE(max(
           (regexp_match(g.name, '^' || regexp_replace(gs.group_prefix, '([.*+?^${}()|\[\]\\])', '\\\1', 'g') || ' (\d+)$'))[1]::integer
         ), 0) + 1)
  FROM public.group_sets gs
  LEFT JOIN public.groups g ON g.set_id = gs.id
  WHERE gs.id = p_set_id
  GROUP BY gs.group_prefix;
$fn$;

-- ----------------------------------------------------------------------------
-- 5. Students
-- ----------------------------------------------------------------------------

/*
 * The student, if the ID and the word from their name agree. One message for
 * every failure, so that it cannot be used to find out which IDs exist.
 */
CREATE OR REPLACE FUNCTION public.group_student(p_student_id text, p_name text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_sid    text := btrim(COALESCE(p_student_id, ''));
  v_name   text;
  v_typed  text[];
  v_tokens text[];
BEGIN
  SELECT name INTO v_name FROM public.students WHERE student_id = v_sid;
  v_typed := array_remove(regexp_split_to_array(
    lower(btrim(COALESCE(p_name, ''))), '[\s,.''’-]+'), '');
  v_tokens := array_remove(regexp_split_to_array(
    lower(COALESCE(v_name, '')), '[\s,.''’-]+'), '');

  IF v_name IS NULL
     OR cardinality(v_typed) = 0
     OR EXISTS (SELECT 1 FROM unnest(v_typed) t WHERE length(t) < 2)
     OR NOT (v_typed <@ v_tokens) THEN
    RAISE EXCEPTION 'That ID and name do not match the class list.'
      USING ERRCODE = 'invalid_authorization_specification';
  END IF;
  RETURN v_sid;
END;
$fn$;

REVOKE ALL ON FUNCTION public.group_student(text, text) FROM public;

/* A grouping a student may act in: visible, class live, and them enrolled. */
CREATE OR REPLACE FUNCTION public.group_set_for_student(p_set_id uuid, p_student_id text)
RETURNS public.group_sets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  s public.group_sets%ROWTYPE;
BEGIN
  -- FOR UPDATE: every student write in a grouping takes this lock first, so
  -- two students cannot both take the last seat in a group.
  SELECT gs.* INTO s
  FROM public.group_sets gs
  JOIN public.classes c ON c.id = gs.class_id AND c.archived_at IS NULL
  JOIN public.enrolments e ON e.class_id = gs.class_id
    AND e.student_id = p_student_id AND e.dropped_on IS NULL
  WHERE gs.id = p_set_id AND gs.is_visible
  FOR UPDATE OF gs;
  IF s.id IS NULL THEN
    RAISE EXCEPTION 'That grouping is not open to you.' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN s;
END;
$fn$;

REVOKE ALL ON FUNCTION public.group_set_for_student(uuid, text) FROM public;

CREATE OR REPLACE FUNCTION public.group_names(p_group_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
  SELECT COALESCE(jsonb_agg(COALESCE(NULLIF(btrim(s.name), ''), 'A classmate')
                            ORDER BY s.name), '[]'::jsonb)
  FROM public.group_members m
  JOIN public.students s ON s.student_id = m.student_id
  WHERE m.group_id = p_group_id;
$fn$;

REVOKE ALL ON FUNCTION public.group_names(uuid) FROM public;

/*
 * Everything a student's group page shows, for every grouping they can see.
 *
 * Names only, for everybody but themselves. Their own gender is reported
 * only as whether to offer the question.
 */
CREATE OR REPLACE FUNCTION public.student_groups(p_student_id text, p_name text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_sid  text := public.group_student(p_student_id, p_name);
  v_out  jsonb;
BEGIN
  SELECT jsonb_build_object(
    'student', jsonb_build_object(
      'student_id', st.student_id,
      'name', st.name,
      'has_gender', st.gender IS NOT NULL,
      'has_country', st.country IS NOT NULL),
    'sets', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', gs.id,
        'class_code', c.code,
        'class_name', c.name,
        'name', gs.name,
        'description', gs.description,
        'min_size', gs.min_size,
        'max_size', gs.max_size,
        'formation_mode', gs.formation_mode,
        'is_open', gs.is_open,
        'allow_leave', gs.allow_leave,
        'ask_gender', gs.ask_gender AND st.gender IS NULL,
        'gender_options', to_jsonb(gs.gender_options),
        'ask_country', gs.ask_country AND st.country IS NULL,
        'country_options', CASE WHEN gs.ask_country AND st.country IS NULL
                                THEN to_jsonb(gs.country_options) ELSE '[]'::jsonb END,
        'topic_mode', gs.topic_mode,
        'topics_open', gs.topics_open,
        'rank_count', gs.rank_count,
        'my_group', (
          SELECT jsonb_build_object(
            'id', g.id,
            'name', g.name,
            'locked', g.locked,
            'members', public.group_names(g.id),
            'topic', (SELECT jsonb_build_object('id', t.id, 'title', t.title,
                                                'description', t.description)
                      FROM public.group_topics t WHERE t.id = g.topic_id),
            'choices', COALESCE((SELECT jsonb_agg(ch.topic_id ORDER BY ch.rank)
                                 FROM public.group_topic_choices ch
                                 WHERE ch.group_id = g.id), '[]'::jsonb))
          FROM public.group_members m
          JOIN public.groups g ON g.id = m.group_id
          WHERE m.set_id = gs.id AND m.student_id = v_sid),
        'groups', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', g.id,
            'name', g.name,
            'locked', g.locked,
            'members', public.group_names(g.id),
            'size', (SELECT count(*) FROM public.group_members m2 WHERE m2.group_id = g.id))
            ORDER BY g.created_at, g.name)
          FROM public.groups g
          WHERE g.set_id = gs.id AND gs.formation_mode = 'self'), '[]'::jsonb),
        'topics', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', t.id,
            'title', t.title,
            'description', t.description,
            'max_groups', COALESCE(t.max_groups, gs.max_groups_per_topic),
            'taken', (SELECT count(*) FROM public.groups g3 WHERE g3.topic_id = t.id))
            ORDER BY t.position, t.title)
          FROM public.group_topics t
          WHERE t.set_id = gs.id AND gs.topic_mode <> 'none'), '[]'::jsonb))
        ORDER BY c.code, gs.created_at, gs.name)
      FROM public.group_sets gs
      JOIN public.classes c ON c.id = gs.class_id AND c.archived_at IS NULL
      JOIN public.enrolments e ON e.class_id = gs.class_id
        AND e.student_id = v_sid AND e.dropped_on IS NULL
      WHERE gs.is_visible), '[]'::jsonb))
  INTO v_out
  FROM public.students st
  WHERE st.student_id = v_sid;

  RETURN v_out;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.student_group_create(
  p_student_id text, p_name text, p_set_id uuid, p_group_name text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_sid   text := public.group_student(p_student_id, p_name);
  s       public.group_sets%ROWTYPE := public.group_set_for_student(p_set_id, v_sid);
  v_name  text := left(btrim(regexp_replace(COALESCE(p_group_name, ''), '\s+', ' ', 'g')), 60);
  v_id    uuid;
BEGIN
  IF s.formation_mode <> 'self' THEN
    RAISE EXCEPTION 'Your lecturer is assigning these groups.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT s.is_open THEN
    RAISE EXCEPTION 'Group forming is closed.' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.group_members WHERE set_id = s.id AND student_id = v_sid) THEN
    RAISE EXCEPTION 'You are already in a group. Leave it first.' USING ERRCODE = 'check_violation';
  END IF;
  IF public.group_refusal(s.id, NULL, v_sid) IS NOT NULL THEN
    RAISE EXCEPTION 'This grouping''s rules do not allow that.' USING ERRCODE = 'check_violation';
  END IF;

  IF v_name = '' THEN
    v_name := public.next_group_name(s.id);
  ELSIF EXISTS (SELECT 1 FROM public.groups
                WHERE set_id = s.id AND lower(btrim(name)) = lower(v_name)) THEN
    RAISE EXCEPTION 'A group already has that name.' USING ERRCODE = 'unique_violation';
  END IF;

  INSERT INTO public.groups (set_id, name, created_by_student)
  VALUES (s.id, v_name, v_sid)
  RETURNING id INTO v_id;
  INSERT INTO public.group_members (set_id, group_id, student_id)
  VALUES (s.id, v_id, v_sid);
  RETURN v_id;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.student_group_join(
  p_student_id text, p_name text, p_group_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_sid  text := public.group_student(p_student_id, p_name);
  g      public.groups%ROWTYPE;
  s      public.group_sets%ROWTYPE;
  v_why  text;
BEGIN
  SELECT * INTO g FROM public.groups WHERE id = p_group_id;
  IF g.id IS NULL THEN
    RAISE EXCEPTION 'That group no longer exists.' USING ERRCODE = 'no_data_found';
  END IF;
  s := public.group_set_for_student(g.set_id, v_sid);

  IF s.formation_mode <> 'self' THEN
    RAISE EXCEPTION 'Your lecturer is assigning these groups.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT s.is_open THEN
    RAISE EXCEPTION 'Group forming is closed.' USING ERRCODE = 'check_violation';
  END IF;
  IF g.locked THEN
    RAISE EXCEPTION 'That group is locked.' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM public.group_members WHERE set_id = s.id AND student_id = v_sid) THEN
    RAISE EXCEPTION 'You are already in a group. Leave it first.' USING ERRCODE = 'check_violation';
  END IF;

  v_why := public.group_refusal(s.id, g.id, v_sid);
  IF v_why = 'full' THEN
    RAISE EXCEPTION 'That group is full.' USING ERRCODE = 'check_violation';
  ELSIF v_why IS NOT NULL THEN
    -- Deliberately no more than this. See the header: the reason would say
    -- something about the people already in the group.
    RAISE EXCEPTION 'That group''s balance rules do not have room for you. Try another group.'
      USING ERRCODE = 'check_violation';
  END IF;

  INSERT INTO public.group_members (set_id, group_id, student_id)
  VALUES (s.id, g.id, v_sid);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.student_group_leave(
  p_student_id text, p_name text, p_set_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_sid    text := public.group_student(p_student_id, p_name);
  s        public.group_sets%ROWTYPE := public.group_set_for_student(p_set_id, v_sid);
  v_group  uuid;
  v_locked boolean;
BEGIN
  IF s.formation_mode <> 'self' THEN
    RAISE EXCEPTION 'Your lecturer is assigning these groups. Ask them to move you.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT s.is_open THEN
    RAISE EXCEPTION 'Group forming is closed.' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT s.allow_leave THEN
    RAISE EXCEPTION 'Leaving a group is turned off. Ask your lecturer.' USING ERRCODE = 'check_violation';
  END IF;

  SELECT m.group_id, g.locked INTO v_group, v_locked
  FROM public.group_members m JOIN public.groups g ON g.id = m.group_id
  WHERE m.set_id = s.id AND m.student_id = v_sid;
  IF v_group IS NULL THEN
    RAISE EXCEPTION 'You are not in a group.' USING ERRCODE = 'no_data_found';
  END IF;
  IF v_locked THEN
    RAISE EXCEPTION 'Your group is locked.' USING ERRCODE = 'check_violation';
  END IF;

  DELETE FROM public.group_members WHERE set_id = s.id AND student_id = v_sid;
  -- The last one out takes an empty group with them, unless staff made it
  -- or it holds a topic: those are somebody's decision, not litter.
  DELETE FROM public.groups g
  WHERE g.id = v_group
    AND g.created_by_student IS NOT NULL
    AND g.topic_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.group_members m WHERE m.group_id = g.id);
END;
$fn$;

/*
 * The student's answer to the gender question, if they choose to give one.
 * Only one of the grouping's own options, and only if nothing is recorded:
 * a roster or staff value is never replaced from here.
 */
CREATE OR REPLACE FUNCTION public.student_set_gender(
  p_student_id text, p_name text, p_set_id uuid, p_gender text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_sid    text := public.group_student(p_student_id, p_name);
  s        public.group_sets%ROWTYPE := public.group_set_for_student(p_set_id, v_sid);
  v_choice text;
BEGIN
  IF NOT s.ask_gender THEN
    RAISE EXCEPTION 'This grouping does not ask for that.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT o INTO v_choice FROM unnest(s.gender_options) o
  WHERE lower(btrim(o)) = lower(btrim(COALESCE(p_gender, '')));
  IF v_choice IS NULL THEN
    RAISE EXCEPTION 'Choose one of the options given.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE public.students SET gender = public.normalize_gender(v_choice)
  WHERE student_id = v_sid AND gender IS NULL;
END;
$fn$;

/* The same, for country of origin. */
CREATE OR REPLACE FUNCTION public.student_set_country(
  p_student_id text, p_name text, p_set_id uuid, p_country text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_sid    text := public.group_student(p_student_id, p_name);
  s        public.group_sets%ROWTYPE := public.group_set_for_student(p_set_id, v_sid);
  v_choice text;
BEGIN
  IF NOT s.ask_country THEN
    RAISE EXCEPTION 'This grouping does not ask for that.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT o INTO v_choice FROM unnest(s.country_options) o
  WHERE lower(btrim(o)) = lower(btrim(COALESCE(p_country, '')));
  IF v_choice IS NULL THEN
    RAISE EXCEPTION 'Choose a country from the list.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE public.students SET country = public.normalize_country(v_choice)
  WHERE student_id = v_sid AND country IS NULL;
END;
$fn$;

/* First come, first served: take a topic for the group, up to its cap. */
CREATE OR REPLACE FUNCTION public.student_group_choose_topic(
  p_student_id text, p_name text, p_set_id uuid, p_topic_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_sid   text := public.group_student(p_student_id, p_name);
  s       public.group_sets%ROWTYPE := public.group_set_for_student(p_set_id, v_sid);
  v_group uuid;
  t       public.group_topics%ROWTYPE;
  v_cap   integer;
  v_taken integer;
BEGIN
  IF s.topic_mode <> 'choose' OR NOT s.topics_open THEN
    RAISE EXCEPTION 'Topics cannot be chosen right now.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT group_id INTO v_group FROM public.group_members
  WHERE set_id = s.id AND student_id = v_sid;
  IF v_group IS NULL THEN
    RAISE EXCEPTION 'Join a group first.' USING ERRCODE = 'check_violation';
  END IF;

  IF p_topic_id IS NULL THEN
    UPDATE public.groups SET topic_id = NULL WHERE id = v_group;
    RETURN;
  END IF;

  SELECT * INTO t FROM public.group_topics WHERE id = p_topic_id AND set_id = s.id;
  IF t.id IS NULL THEN
    RAISE EXCEPTION 'That topic is not in this grouping.' USING ERRCODE = 'no_data_found';
  END IF;
  v_cap := COALESCE(t.max_groups, s.max_groups_per_topic);
  SELECT count(*) INTO v_taken FROM public.groups
  WHERE topic_id = t.id AND id <> v_group;
  IF v_cap IS NOT NULL AND v_taken >= v_cap THEN
    RAISE EXCEPTION 'That topic has been taken. Choose another.' USING ERRCODE = 'check_violation';
  END IF;

  UPDATE public.groups SET topic_id = t.id WHERE id = v_group;
END;
$fn$;

/* Ranked choices, replacing any the group gave before. Staff assign later. */
CREATE OR REPLACE FUNCTION public.student_group_rank_topics(
  p_student_id text, p_name text, p_set_id uuid, p_topic_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_sid   text := public.group_student(p_student_id, p_name);
  s       public.group_sets%ROWTYPE := public.group_set_for_student(p_set_id, v_sid);
  v_group uuid;
  v_ids   uuid[] := COALESCE(p_topic_ids, '{}');
BEGIN
  IF s.topic_mode <> 'rank' OR NOT s.topics_open THEN
    RAISE EXCEPTION 'Topic choices are closed.' USING ERRCODE = 'check_violation';
  END IF;
  SELECT group_id INTO v_group FROM public.group_members
  WHERE set_id = s.id AND student_id = v_sid;
  IF v_group IS NULL THEN
    RAISE EXCEPTION 'Join a group first.' USING ERRCODE = 'check_violation';
  END IF;
  IF cardinality(v_ids) > s.rank_count THEN
    RAISE EXCEPTION 'Choose at most % topics.', s.rank_count USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (SELECT count(DISTINCT x) FROM unnest(v_ids) x) <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'Each topic can be chosen once.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_ids) x
             WHERE NOT EXISTS (SELECT 1 FROM public.group_topics t
                               WHERE t.id = x AND t.set_id = s.id)) THEN
    RAISE EXCEPTION 'That topic is not in this grouping.' USING ERRCODE = 'no_data_found';
  END IF;

  DELETE FROM public.group_topic_choices WHERE group_id = v_group;
  INSERT INTO public.group_topic_choices (group_id, topic_id, rank)
  SELECT v_group, x, ord FROM unnest(v_ids) WITH ORDINALITY AS u(x, ord);
END;
$fn$;

DO $grant$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.student_groups(text, text)',
    'public.student_group_create(text, text, uuid, text)',
    'public.student_group_join(text, text, uuid)',
    'public.student_group_leave(text, text, uuid)',
    'public.student_set_gender(text, text, uuid, text)',
    'public.student_set_country(text, text, uuid, text)',
    'public.student_group_choose_topic(text, text, uuid, uuid)',
    'public.student_group_rank_topics(text, text, uuid, uuid[])'
  ]
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', f);
  END LOOP;
END;
$grant$;

-- ----------------------------------------------------------------------------
-- 6. Staff
-- ----------------------------------------------------------------------------

/* Everything the builder screen needs about one grouping, in one read. */
CREATE OR REPLACE FUNCTION public.staff_group_board(p_set_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_class uuid := public.group_set_class(p_set_id);
BEGIN
  IF v_class IS NULL OR NOT public.can_access_class(v_class) THEN
    RAISE EXCEPTION 'you do not manage that class' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN jsonb_build_object(
    'set', (SELECT to_jsonb(gs) FROM public.group_sets gs WHERE gs.id = p_set_id),
    'groups', COALESCE((
      SELECT jsonb_agg(to_jsonb(g) ORDER BY g.created_at, g.name)
      FROM public.groups g WHERE g.set_id = p_set_id), '[]'::jsonb),
    'students', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'student_id', e.student_id,
        'name', st.name,
        'cohort', co.label,
        'email', st.email,
        'gender', st.gender,
        'country', st.country,
        'attributes', e.attributes,
        'group_id', m.group_id,
        'auto_placed', COALESCE(m.auto_placed, false),
        'joined_at', m.joined_at)
        ORDER BY st.name NULLS LAST, e.student_id)
      FROM public.enrolments e
      JOIN public.students st ON st.student_id = e.student_id
      JOIN public.cohorts co ON co.id = e.cohort_id
      LEFT JOIN public.group_members m ON m.set_id = p_set_id AND m.student_id = e.student_id
      WHERE e.class_id = v_class AND e.dropped_on IS NULL), '[]'::jsonb),
    'topics', COALESCE((
      SELECT jsonb_agg(to_jsonb(t) ORDER BY t.position, t.title)
      FROM public.group_topics t WHERE t.set_id = p_set_id), '[]'::jsonb),
    'choices', COALESCE((
      SELECT jsonb_agg(to_jsonb(ch) ORDER BY ch.group_id, ch.rank)
      FROM public.group_topic_choices ch
      JOIN public.groups g ON g.id = ch.group_id
      WHERE g.set_id = p_set_id), '[]'::jsonb)
  );
END;
$fn$;

/* Per class: how far each grouping has got, for the cards on Home. */
CREATE OR REPLACE FUNCTION public.staff_group_summary(p_class_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  IF NOT public.can_access_class(p_class_id) THEN
    RAISE EXCEPTION 'you do not manage that class' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', gs.id,
      'name', gs.name,
      'is_visible', gs.is_visible,
      'is_open', gs.is_open,
      'groups', (SELECT count(*) FROM public.groups g WHERE g.set_id = gs.id),
      'placed', (SELECT count(*) FROM public.group_members m
                 JOIN public.enrolments e ON e.student_id = m.student_id
                   AND e.class_id = gs.class_id AND e.dropped_on IS NULL
                 WHERE m.set_id = gs.id),
      'students', (SELECT count(*) FROM public.enrolments e
                   WHERE e.class_id = gs.class_id AND e.dropped_on IS NULL),
      'all_locked', NOT EXISTS (SELECT 1 FROM public.groups g
                                WHERE g.set_id = gs.id AND NOT g.locked)
                    AND EXISTS (SELECT 1 FROM public.groups g WHERE g.set_id = gs.id))
      ORDER BY gs.created_at)
    FROM public.group_sets gs WHERE gs.class_id = p_class_id), '[]'::jsonb);
END;
$fn$;

/*
 * Apply an auto-assign plan in one go.
 *
 * The search runs in the browser, where it is easy to change and test; this
 * only writes its answer. {"new_groups": [{"key": "n1", "name": "Group 7"}],
 * "placements": [{"student_id": "S1", "group": "<uuid or key>"}]}. Every
 * placement is marked auto_placed, so the next run may move it again.
 */
CREATE OR REPLACE FUNCTION public.staff_apply_groups(p_set_id uuid, p_plan jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_class  uuid := public.group_set_class(p_set_id);
  v_keys   jsonb := '{}'::jsonb;
  r        jsonb;
  v_id     uuid;
  v_target uuid;
  n_new    integer := 0;
  n_placed integer := 0;
BEGIN
  IF v_class IS NULL OR NOT public.can_access_class(v_class) THEN
    RAISE EXCEPTION 'you do not manage that class' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM public.group_sets WHERE id = p_set_id FOR UPDATE;

  FOR r IN SELECT * FROM jsonb_array_elements(COALESCE(p_plan -> 'new_groups', '[]'::jsonb)) LOOP
    INSERT INTO public.groups (set_id, name)
    VALUES (p_set_id, COALESCE(NULLIF(left(btrim(r ->> 'name'), 60), ''),
                               public.next_group_name(p_set_id)))
    RETURNING id INTO v_id;
    v_keys := v_keys || jsonb_build_object(r ->> 'key', v_id);
    n_new := n_new + 1;
  END LOOP;

  FOR r IN SELECT * FROM jsonb_array_elements(COALESCE(p_plan -> 'placements', '[]'::jsonb)) LOOP
    v_target := COALESCE((v_keys ->> (r ->> 'group'))::uuid, (r ->> 'group')::uuid);
    IF NOT EXISTS (SELECT 1 FROM public.groups WHERE id = v_target AND set_id = p_set_id) THEN
      RAISE EXCEPTION 'that group is not in this grouping' USING ERRCODE = 'foreign_key_violation';
    END IF;
    INSERT INTO public.group_members (set_id, group_id, student_id, auto_placed)
    VALUES (p_set_id, v_target, r ->> 'student_id', true)
    ON CONFLICT (set_id, student_id)
      DO UPDATE SET group_id = EXCLUDED.group_id, auto_placed = true, joined_at = now();
    n_placed := n_placed + 1;
  END LOOP;

  RETURN jsonb_build_object('created', n_new, 'placed', n_placed);
END;
$fn$;

/* Topics for many groups at once: {"<group id>": "<topic id>" or null}. */
CREATE OR REPLACE FUNCTION public.staff_apply_topics(p_set_id uuid, p_assign jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  v_class uuid := public.group_set_class(p_set_id);
  r       record;
  n       integer := 0;
BEGIN
  IF v_class IS NULL OR NOT public.can_access_class(v_class) THEN
    RAISE EXCEPTION 'you do not manage that class' USING ERRCODE = 'insufficient_privilege';
  END IF;
  FOR r IN SELECT key, value FROM jsonb_each_text(COALESCE(p_assign, '{}'::jsonb)) LOOP
    UPDATE public.groups SET topic_id = NULLIF(r.value, '')::uuid
    WHERE id = r.key::uuid AND set_id = p_set_id;
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$fn$;

DO $grant$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.staff_group_board(uuid)',
    'public.staff_group_summary(uuid)',
    'public.staff_apply_groups(uuid, jsonb)',
    'public.staff_apply_topics(uuid, jsonb)'
  ]
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END;
$grant$;
