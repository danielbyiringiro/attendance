-- ============================================================================
-- Migration 064 — groups, topics, and what a roster can say about a student
--
-- What is checked:
--
--   roster details     email, gender and attributes land; an existing email
--                      or gender is not overwritten; nobody outside the class
--                      is touched
--   who a student is   a wrong name, a too-short word or an unknown ID all get
--                      the same refusal
--   joining            a minimum that can no longer fit refuses; a limit
--                      refuses; full is full; locked is locked; the message
--                      says nothing about who is already in the group
--   leaving            the last student out takes their empty group with them
--   gender, country    offered only when asked, only from the list, never over
--                      a recorded value; a country-diversity rule refuses a
--                      join that leaves no seat for a second country; "USA"
--                      and "United States" are one country
--   topics             first come up to a cap; ranked choices replace earlier
--                      ones
--   staff              auto-assign plans land atomically; the board reads
--   anon               reads none of the tables, and sees no grouping of a
--                      class it is not in
--
-- Wrapped in a transaction that is rolled back.
-- ============================================================================

BEGIN;

-- The "Project 1" grouping out of a student's page, by name: the class has two
-- groupings, and their order is not what these checks are about.
CREATE FUNCTION pg_temp.p1(p jsonb) RETURNS jsonb LANGUAGE sql AS $$
  SELECT x FROM jsonb_array_elements(p -> 'sets') x WHERE x ->> 'name' = 'Project 1';
$$;

SET ROLE authenticated;
SET request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';

DO $setup$
DECLARE
  v_class uuid;
  v_other uuid;
  v_a     uuid;
  v_oa    uuid;
  v_set   uuid;
  r       jsonb;
BEGIN
  v_class := (public.create_class('ASSERT-064', 'Groups',
                CURRENT_DATE - 30, CURRENT_DATE + 60, 'Africa/Accra', 1) ->> 'class_id')::uuid;
  v_other := (public.create_class('ASSERT-064B', 'Elsewhere',
                CURRENT_DATE - 30, CURRENT_DATE + 60, 'Africa/Accra', 1) ->> 'class_id')::uuid;
  PERFORM set_config('t064.class', v_class::text, false);
  SELECT id INTO v_a  FROM public.cohorts WHERE class_id = v_class AND label = 'A';
  SELECT id INTO v_oa FROM public.cohorts WHERE class_id = v_other AND label = 'A';
  PERFORM set_config('t064.cohort', v_a::text, false);

  PERFORM public.upsert_enrolments(v_a, '[
    {"student_id": "G1", "name": "Ama Owusu"},
    {"student_id": "G2", "name": "Kofi Mensah"},
    {"student_id": "G3", "name": "Yaw Boateng"},
    {"student_id": "G4", "name": "Esi Asante"},
    {"student_id": "G5", "name": "Kwame Darko"},
    {"student_id": "G6", "name": "Abena Osei"},
    {"student_id": "G7", "name": "Kojo Addo"}
  ]'::jsonb);
  PERFORM public.upsert_enrolments(v_oa, '[{"student_id": "OUT1", "name": "Other Person"}]'::jsonb);

  -- An email already on record stays.
  UPDATE public.students SET email = 'kept@example.edu' WHERE student_id = 'G2';

  r := public.save_roster_details(v_a, '[
    {"student_id": "G1", "email": "Ama@Example.edu", "gender": "f", "country": "USA", "attributes": {"Programme": "CS"}},
    {"student_id": "G2", "email": "new@example.edu", "gender": "M", "country": "Ghana", "attributes": {"Programme": "CS", "Country": "ignored"}},
    {"student_id": "G3", "gender": "male", "attributes": {"Programme": "Maths"}},
    {"student_id": "G4", "gender": "Female", "attributes": {"Programme": "CS"}},
    {"student_id": "G5", "gender": "m", "attributes": {"Programme": "CS"}},
    {"student_id": "G6", "email": "not an address", "attributes": {"Programme": "Maths", "gender": "ignored"}},
    {"student_id": "OUT1", "email": "reach@example.edu", "gender": "f"}
  ]'::jsonb);

  IF (r ->> 'emails')::int <> 1 OR (r ->> 'genders')::int <> 5 OR (r ->> 'countries')::int <> 2 THEN
    RAISE EXCEPTION '064: roster details counted wrong: %', r;
  END IF;

  INSERT INTO public.group_sets (class_id, name, min_size, max_size, formation_mode,
                                 is_visible, is_open, ask_gender, rules,
                                 topic_mode, topics_open, max_groups_per_topic)
  VALUES (v_class, 'Project 1', 2, 3, 'self', true, true, true,
          '[{"kind": "min_value", "attribute": "gender", "value": "Female", "count": 1},
            {"kind": "max_same", "attribute": "Programme", "count": 2}]'::jsonb,
          'choose', true, 1)
  RETURNING id INTO v_set;
  PERFORM set_config('t064.set', v_set::text, false);
END;
$setup$;

-- ----------------------------------------------------------------------------
-- Roster details
-- ----------------------------------------------------------------------------

RESET ROLE;

DO $roster$
BEGIN
  IF (SELECT email FROM public.students WHERE student_id = 'G1') <> 'ama@example.edu' THEN
    RAISE EXCEPTION '064: an uploaded email was not stored, lower-cased';
  END IF;
  IF (SELECT email FROM public.students WHERE student_id = 'G2') <> 'kept@example.edu' THEN
    RAISE EXCEPTION '064: an upload overwrote an email already on record';
  END IF;
  IF (SELECT email FROM public.students WHERE student_id = 'G6') IS NOT NULL THEN
    RAISE EXCEPTION '064: something that is not an email address was stored as one';
  END IF;
  IF (SELECT gender FROM public.students WHERE student_id = 'G1') <> 'Female'
     OR (SELECT gender FROM public.students WHERE student_id = 'G3') <> 'Male' THEN
    RAISE EXCEPTION '064: gender spellings were not folded';
  END IF;
  IF (SELECT country FROM public.students WHERE student_id = 'G1') <> 'United States' THEN
    RAISE EXCEPTION '064: "USA" was not folded to one country';
  END IF;
  IF (SELECT attributes FROM public.enrolments WHERE student_id = 'G2') ? 'Country' THEN
    RAISE EXCEPTION '064: a "Country" attribute was kept beside the country column';
  END IF;
  IF (SELECT email FROM public.students WHERE student_id = 'OUT1') IS NOT NULL
     OR (SELECT gender FROM public.students WHERE student_id = 'OUT1') IS NOT NULL THEN
    RAISE EXCEPTION '064: an upload reached a student outside the class';
  END IF;
  IF (SELECT attributes FROM public.enrolments WHERE student_id = 'G6')
     <> '{"Programme": "Maths"}'::jsonb THEN
    RAISE EXCEPTION '064: attributes wrong, or a "gender" attribute was kept: %',
      (SELECT attributes FROM public.enrolments WHERE student_id = 'G6');
  END IF;
END;
$roster$;

-- ----------------------------------------------------------------------------
-- Students, as anon
-- ----------------------------------------------------------------------------

SET ROLE anon;

DO $identity$
DECLARE
  bad text[] := ARRAY[]::text[];
  msg text;
  pair text[];
BEGIN
  FOREACH pair SLICE 1 IN ARRAY ARRAY[
    ARRAY['G1', 'Mensah'],     -- somebody else's surname
    ARRAY['G1', 'O'],          -- too short to mean anything
    ARRAY['NOPE', 'Owusu'],    -- no such ID
    ARRAY['G1', '']            -- nothing typed
  ] LOOP
    BEGIN
      PERFORM public.student_groups(pair[1], pair[2]);
      bad := bad || (pair[1] || '/' || pair[2] || ' was let in');
    EXCEPTION WHEN invalid_authorization_specification THEN
      msg := SQLERRM;
      IF msg <> 'That ID and name do not match the class list.' THEN
        bad := bad || ('different message: ' || msg);
      END IF;
    END;
  END LOOP;
  IF cardinality(bad) > 0 THEN
    RAISE EXCEPTION '064: identity check: %', array_to_string(bad, '; ');
  END IF;

  -- Either word of the name, in any case, with spaces around it.
  PERFORM public.student_groups('G1', '  owusu ');
  PERFORM public.student_groups(' G1', 'Ama');
END;
$identity$;

DO $anon_tables$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['group_sets', 'groups', 'group_members', 'group_topics', 'group_topic_choices']
  LOOP
    BEGIN
      EXECUTE format('SELECT count(*) FROM public.%I', t);
      RAISE EXCEPTION '064: anon read public.%', t;
    EXCEPTION WHEN insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
END;
$anon_tables$;

DO $visibility$
DECLARE
  v jsonb;
BEGIN
  v := public.student_groups('OUT1', 'Other');
  IF jsonb_array_length(v -> 'sets') <> 0 THEN
    RAISE EXCEPTION '064: a student saw a grouping of a class they are not in';
  END IF;

  v := public.student_groups('G6', 'Abena');
  IF jsonb_array_length(v -> 'sets') <> 1 THEN
    RAISE EXCEPTION '064: a student in the class did not see its grouping';
  END IF;
  IF (pg_temp.p1(v) ->> 'ask_gender')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION '064: no gender on record and the grouping asks, but it was not offered';
  END IF;
  IF (pg_temp.p1(public.student_groups('G1', 'Ama')) ->> 'ask_gender')::boolean THEN
    RAISE EXCEPTION '064: the gender question was offered to somebody it is already known for';
  END IF;
END;
$visibility$;

DO $joining$
DECLARE
  v_set  uuid := current_setting('t064.set')::uuid;
  v_g    uuid;
  v_msg  text;
  v      jsonb;
BEGIN
  -- G2 (Male, CS) starts a group; max 3, needs a woman.
  v_g := public.student_group_create('G2', 'Kofi', v_set, '  The   Pioneers ');
  IF (pg_temp.p1(public.student_groups('G2', 'Kofi')) -> 'my_group' ->> 'name') <> 'The Pioneers' THEN
    RAISE EXCEPTION '064: a group name was not tidied';
  END IF;
  PERFORM set_config('t064.g', v_g::text, false);

  -- G3 (Male, Maths): two men, one seat left, the woman still fits.
  PERFORM public.student_group_join('G3', 'Boateng', v_g);

  -- G5 (Male, CS): three men would leave no seat for the woman.
  BEGIN
    PERFORM public.student_group_join('G5', 'Darko', v_g);
    RAISE EXCEPTION '064: a join that left no room for a required member was allowed';
  EXCEPTION WHEN check_violation THEN
    v_msg := SQLERRM;
  END;
  IF v_msg ~* '(female|male|gender|woman|man\M|programme|cs\M)' THEN
    RAISE EXCEPTION '064: the refusal says something about the group''s members: %', v_msg;
  END IF;

  -- G4 (Female, CS) fills it.
  PERFORM public.student_group_join('G4', 'Esi', v_g);

  BEGIN
    PERFORM public.student_group_join('G6', 'Abena', v_g);
    RAISE EXCEPTION '064: a full group took a fourth';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'That group is full.' THEN
      RAISE EXCEPTION '064: full was reported as: %', SQLERRM;
    END IF;
  END;

  -- Somebody already in a group cannot start another.
  BEGIN
    PERFORM public.student_group_create('G4', 'Esi', v_set, NULL);
    RAISE EXCEPTION '064: a student in a group started a second one';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- What a student sees of their group: names, and nothing about anyone.
  v := pg_temp.p1(public.student_groups('G2', 'Kofi'));
  IF v -> 'my_group' -> 'members' <> '["Esi Asante", "Kofi Mensah", "Yaw Boateng"]'::jsonb THEN
    RAISE EXCEPTION '064: own group members wrong: %', v -> 'my_group' -> 'members';
  END IF;
  -- The grouping's own list of answers is meant to be there; nothing else is.
  IF (v - 'gender_options')::text ~* '(Female|"Male"|Programme|example\.edu)' THEN
    RAISE EXCEPTION '064: a student''s view carries other students'' details: %', v;
  END IF;
END;
$joining$;

DO $max_same$
DECLARE
  v_set uuid := current_setting('t064.set')::uuid;
  v_g   uuid;
BEGIN
  -- G1 (Female, CS) starts a group, G5 (Male, CS) joins: two from CS.
  v_g := public.student_group_create('G1', 'Ama', v_set, NULL);
  IF (pg_temp.p1(public.student_groups('G1', 'Ama')) -> 'my_group' ->> 'name') <> 'Group 1' THEN
    RAISE EXCEPTION '064: an unnamed group was called %',
      pg_temp.p1(public.student_groups('G1', 'Ama')) -> 'my_group' ->> 'name';
  END IF;
  PERFORM public.student_group_join('G5', 'Kwame', v_g);
  PERFORM set_config('t064.g2', v_g::text, false);
END;
$max_same$;

-- A third from CS, as staff, to get past the identity check: G7 has none.
RESET ROLE;
UPDATE public.enrolments SET attributes = '{"Programme": "cs "}'::jsonb WHERE student_id = 'G7';
UPDATE public.students SET gender = 'Female' WHERE student_id = 'G7';
SET ROLE anon;

DO $max_same_refuses$
BEGIN
  PERFORM public.student_group_join('G7', 'Addo', current_setting('t064.g2')::uuid);
  RAISE EXCEPTION '064: a third member from one programme was allowed, past a limit of two';
EXCEPTION WHEN check_violation THEN
  NULL;
END;
$max_same_refuses$;

DO $locking_and_leaving$
DECLARE
  v_set uuid := current_setting('t064.set')::uuid;
  v_g   uuid;
BEGIN
  -- G6 starts a group alone and leaves it: it goes.
  v_g := public.student_group_create('G6', 'Osei', v_set, 'Short lived');
  PERFORM public.student_group_leave('G6', 'Osei', v_set);
  IF EXISTS (SELECT 1
             FROM jsonb_array_elements(pg_temp.p1(public.student_groups('G6', 'Osei')) -> 'groups') x
             WHERE x ->> 'name' = 'Short lived') THEN
    RAISE EXCEPTION '064: an empty student group outlived its last member';
  END IF;
END;
$locking_and_leaving$;

RESET ROLE;
UPDATE public.groups SET locked = true WHERE id = current_setting('t064.g2')::uuid;
SET ROLE anon;

DO $locked$
BEGIN
  BEGIN
    PERFORM public.student_group_leave('G5', 'Darko', current_setting('t064.set')::uuid);
    RAISE EXCEPTION '064: a student left a locked group';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.student_group_join('G6', 'Abena', current_setting('t064.g2')::uuid);
    RAISE EXCEPTION '064: a student joined a locked group';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$locked$;

DO $gender$
DECLARE
  v_set uuid := current_setting('t064.set')::uuid;
BEGIN
  BEGIN
    PERFORM public.student_set_gender('G6', 'Abena', v_set, 'Robot');
    RAISE EXCEPTION '064: a gender outside the grouping''s options was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.student_set_gender('G6', 'Abena', v_set, 'female');
  -- And from here it cannot be changed: the student's word is taken once.
  PERFORM public.student_set_gender('G6', 'Abena', v_set, 'Male');
END;
$gender$;

RESET ROLE;
DO $gender_check$
BEGIN
  IF (SELECT gender FROM public.students WHERE student_id = 'G6') IS DISTINCT FROM 'Female' THEN
    RAISE EXCEPTION '064: the student''s own answer was not kept as given (got %)',
      (SELECT gender FROM public.students WHERE student_id = 'G6');
  END IF;
END;
$gender_check$;

-- ----------------------------------------------------------------------------
-- Country: asked, answered, and a diversity rule that refuses
-- ----------------------------------------------------------------------------

DO $country_setup$
DECLARE
  v_set uuid;
BEGIN
  INSERT INTO public.group_sets (class_id, name, min_size, max_size, is_visible, is_open,
                                 ask_country, rules)
  VALUES (current_setting('t064.class')::uuid, 'Mixed', 1, 2, true, true, true,
          '[{"kind": "min_distinct", "attribute": "country", "count": 2}]'::jsonb)
  RETURNING id INTO v_set;
  PERFORM set_config('t064.mixed', v_set::text, false);
  UPDATE public.students SET country = 'Ghana' WHERE student_id IN ('G3', 'G4');
END;
$country_setup$;

SET ROLE anon;

DO $country$
DECLARE
  v_set uuid := current_setting('t064.mixed')::uuid;
  v     jsonb;
  v_g   uuid;
BEGIN
  SELECT x INTO v FROM jsonb_array_elements(public.student_groups('G5', 'Kwame') -> 'sets') x
  WHERE x ->> 'name' = 'Mixed';
  IF (v ->> 'ask_country')::boolean IS NOT TRUE OR jsonb_array_length(v -> 'country_options') < 190 THEN
    RAISE EXCEPTION '064: country was not offered, with the full list, to a student without one';
  END IF;
  SELECT x INTO v FROM jsonb_array_elements(public.student_groups('G3', 'Yaw') -> 'sets') x
  WHERE x ->> 'name' = 'Mixed';
  IF (v ->> 'ask_country')::boolean OR jsonb_array_length(v -> 'country_options') <> 0 THEN
    RAISE EXCEPTION '064: country was asked of somebody it is known for';
  END IF;

  BEGIN
    PERFORM public.student_set_country('G5', 'Kwame', v_set, 'Atlantis');
    RAISE EXCEPTION '064: a country not on the list was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  PERFORM public.student_set_country('G5', 'Kwame', v_set, 'nigeria');

  -- G3 (Ghana) starts a group of two that needs two countries.
  v_g := public.student_group_create('G3', 'Yaw', v_set, NULL);
  -- G4 is also from Ghana: the last seat would go without a second country.
  BEGIN
    PERFORM public.student_group_join('G4', 'Esi', v_g);
    RAISE EXCEPTION '064: a join that left no room for a second country was allowed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- G5, now from Nigeria, fits.
  PERFORM public.student_group_join('G5', 'Kwame', v_g);
END;
$country$;

RESET ROLE;
DO $country_check$
BEGIN
  IF (SELECT country FROM public.students WHERE student_id = 'G5') IS DISTINCT FROM 'Nigeria' THEN
    RAISE EXCEPTION '064: the student''s country was not kept as the list spells it (got %)',
      (SELECT country FROM public.students WHERE student_id = 'G5');
  END IF;
END;
$country_check$;

-- ----------------------------------------------------------------------------
-- Topics
-- ----------------------------------------------------------------------------

INSERT INTO public.group_topics (set_id, title, description, position)
VALUES (current_setting('t064.set')::uuid, 'Solar dryers', 'Drying crops with the sun', 1),
       (current_setting('t064.set')::uuid, 'Water filters', NULL, 2);
SET ROLE anon;

DO $choose$
DECLARE
  v_set uuid := current_setting('t064.set')::uuid;
  v_t1  uuid;
BEGIN
  SELECT (x ->> 'id')::uuid INTO v_t1
  FROM jsonb_array_elements(pg_temp.p1(public.student_groups('G2', 'Kofi')) -> 'topics') x
  WHERE x ->> 'title' = 'Solar dryers';

  PERFORM public.student_group_choose_topic('G2', 'Kofi', v_set, v_t1);
  -- Cap of one: the other group cannot have it.
  BEGIN
    PERFORM public.student_group_choose_topic('G1', 'Ama', v_set, v_t1);
    RAISE EXCEPTION '064: a topic past its cap was taken';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- Re-choosing your own topic is not "taken".
  PERFORM public.student_group_choose_topic('G3', 'Yaw', v_set, v_t1);

  IF (pg_temp.p1(public.student_groups('G4', 'Esi')) -> 'my_group' -> 'topic' ->> 'title')
     IS DISTINCT FROM 'Solar dryers' THEN
    RAISE EXCEPTION '064: a group member does not see the group''s topic';
  END IF;
END;
$choose$;

RESET ROLE;
UPDATE public.group_sets SET topic_mode = 'rank', rank_count = 2
WHERE id = current_setting('t064.set')::uuid;
SET ROLE anon;

DO $rank$
DECLARE
  v_set uuid := current_setting('t064.set')::uuid;
  v_ids uuid[];
  v     jsonb;
BEGIN
  SELECT array_agg((x ->> 'id')::uuid ORDER BY x ->> 'title') INTO v_ids
  FROM jsonb_array_elements(pg_temp.p1(public.student_groups('G1', 'Ama')) -> 'topics') x;

  PERFORM public.student_group_rank_topics('G1', 'Ama', v_set, v_ids);
  PERFORM public.student_group_rank_topics('G5', 'Kwame', v_set, ARRAY[v_ids[2], v_ids[1]]);
  v := pg_temp.p1(public.student_groups('G1', 'Ama')) -> 'my_group' -> 'choices';
  IF v <> to_jsonb(ARRAY[v_ids[2], v_ids[1]]) THEN
    RAISE EXCEPTION '064: new rankings did not replace the old: %', v;
  END IF;

  BEGIN
    PERFORM public.student_group_rank_topics('G1', 'Ama', v_set, ARRAY[v_ids[1], v_ids[1]]);
    RAISE EXCEPTION '064: one topic was ranked twice';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END;
$rank$;

-- ----------------------------------------------------------------------------
-- Staff
-- ----------------------------------------------------------------------------

RESET ROLE;
SET ROLE authenticated;
SET request.jwt.claim.sub = '11111111-1111-1111-1111-111111111111';

DO $staff$
DECLARE
  v_set   uuid := current_setting('t064.set')::uuid;
  v_board jsonb;
  r       jsonb;
BEGIN
  -- G6 and G7 have no group. Put them in a new one in one go.
  r := public.staff_apply_groups(v_set, '{
    "new_groups": [{"key": "n1", "name": ""}],
    "placements": [{"student_id": "G6", "group": "n1"}, {"student_id": "G7", "group": "n1"}]
  }'::jsonb);
  IF (r ->> 'created')::int <> 1 OR (r ->> 'placed')::int <> 2 THEN
    RAISE EXCEPTION '064: plan applied wrong: %', r;
  END IF;

  v_board := public.staff_group_board(v_set);
  IF jsonb_array_length(v_board -> 'groups') <> 3 THEN
    RAISE EXCEPTION '064: expected 3 groups on the board, got %', jsonb_array_length(v_board -> 'groups');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_board -> 'students') x WHERE x ->> 'group_id' IS NULL) THEN
    RAISE EXCEPTION '064: somebody is still without a group after the plan';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.groups WHERE set_id = v_set AND name = 'Group 2') THEN
    RAISE EXCEPTION '064: the plan''s unnamed group did not get the next number';
  END IF;

  -- A plan cannot reach into another grouping.
  BEGIN
    PERFORM public.staff_apply_groups(v_set, jsonb_build_object('placements',
      jsonb_build_array(jsonb_build_object('student_id', 'G6', 'group', gen_random_uuid()))));
    RAISE EXCEPTION '064: a placement into a group outside the grouping was accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  -- And a member must be in the class.
  BEGIN
    INSERT INTO public.group_members (set_id, group_id, student_id)
    SELECT v_set, id, 'OUT1' FROM public.groups WHERE set_id = v_set LIMIT 1;
    RAISE EXCEPTION '064: somebody outside the class was put in a group';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  -- Staff correct a student; unlike an upload, this overwrites.
  PERFORM public.staff_set_student_profile(current_setting('t064.class')::uuid, 'G1',
    'Male', 'uk', NULL, NULL);

  IF (SELECT created_by FROM public.group_sets WHERE id = v_set) IS NULL THEN
    RAISE EXCEPTION '064: a grouping does not say who made it';
  END IF;

  IF jsonb_array_length(public.staff_group_summary(current_setting('t064.class')::uuid)) <> 2 THEN
    RAISE EXCEPTION '064: the class summary does not list both groupings';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.staff_group_board(v_set) -> 'students') x
                 WHERE x ->> 'student_id' = 'G1' AND x ->> 'country' = 'United Kingdom'
                   AND x ->> 'gender' = 'Male') THEN
    RAISE EXCEPTION '064: a staff correction did not overwrite gender and country';
  END IF;
END;
$staff$;

-- Somebody not on the class reads nothing and changes nothing.
SET request.jwt.claim.sub = '22222222-2222-2222-2222-222222222222';
DO $stranger$
BEGIN
  BEGIN
    PERFORM public.staff_group_board(current_setting('t064.set')::uuid);
    RAISE EXCEPTION '064: a stranger read the board';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.group_sets) THEN
    RAISE EXCEPTION '064: a stranger can see a class''s groupings';
  END IF;
END;
$stranger$;

ROLLBACK;
