// Groups and topics (migration 064).
//
// Staff read and write the tables directly, under RLS, except where one action
// has to land as a whole: the board read, an auto-assign plan, a topic share.
// Students never touch the tables; every student call is a function that
// checks their ID and a word of their name, and returns names only.

import { supabase } from "@/lib/supabase";
import type { AssignPlan, GroupRule } from "@/lib/groupRules";

const fail = (what: string, error: { message: string } | null): never => {
  throw new Error(`${what}: ${error?.message ?? "unknown error"}`);
};

/** Students see the server's own sentence, which is written for them. */
const studentFail = (error: { message: string } | null): never => {
  throw new Error(error?.message ?? "Something went wrong. Try again.");
};

export type FormationMode = "self" | "staff";
export type TopicMode = "none" | "choose" | "rank" | "staff";

export interface GroupSet {
  id: string;
  class_id: string;
  name: string;
  description: string | null;
  min_size: number;
  max_size: number;
  formation_mode: FormationMode;
  is_visible: boolean;
  is_open: boolean;
  allow_leave: boolean;
  ask_gender: boolean;
  gender_options: string[];
  ask_country: boolean;
  country_options: string[];
  group_prefix: string;
  rules: GroupRule[];
  topic_mode: TopicMode;
  topics_open: boolean;
  max_groups_per_topic: number | null;
  rank_count: number;
  created_at: string;
}

export type GroupSetDraft = Partial<Omit<GroupSet, "id" | "class_id" | "created_at">>;

export interface GroupRow {
  id: string;
  set_id: string;
  name: string;
  locked: boolean;
  topic_id: string | null;
  created_by_student: string | null;
  created_at: string;
}

export interface BoardStudentRow {
  student_id: string;
  name: string | null;
  cohort: string;
  email: string | null;
  gender: string | null;
  country: string | null;
  attributes: Record<string, string>;
  group_id: string | null;
  auto_placed: boolean;
  joined_at: string | null;
}

export interface TopicRow {
  id: string;
  set_id: string;
  title: string;
  description: string | null;
  max_groups: number | null;
  position: number;
}

export interface ChoiceRow {
  group_id: string;
  topic_id: string;
  rank: number;
}

export interface Board {
  set: GroupSet;
  groups: GroupRow[];
  students: BoardStudentRow[];
  topics: TopicRow[];
  choices: ChoiceRow[];
}

export interface GroupSetSummary {
  id: string;
  name: string;
  is_visible: boolean;
  is_open: boolean;
  groups: number;
  placed: number;
  students: number;
  all_locked: boolean;
}

// ---- staff ----------------------------------------------------------------

export const listGroupSets = async (classId: string): Promise<GroupSet[]> => {
  const { data, error } = await supabase
    .from("group_sets")
    .select("*")
    .eq("class_id", classId)
    .order("created_at", { ascending: true });
  if (error) fail("Could not load the groupings", error);
  return (data ?? []) as GroupSet[];
};

export const groupSummary = async (classId: string): Promise<GroupSetSummary[]> => {
  const { data, error } = await supabase.rpc("staff_group_summary", { p_class_id: classId });
  if (error) fail("Could not load the groupings", error);
  return (data ?? []) as GroupSetSummary[];
};

export const createGroupSet = async (classId: string, draft: GroupSetDraft): Promise<GroupSet> => {
  const { data, error } = await supabase
    .from("group_sets")
    .insert({ ...draft, class_id: classId })
    .select("*")
    .single();
  if (error) fail("Could not create the grouping", error);
  return data as GroupSet;
};

export const updateGroupSet = async (id: string, patch: GroupSetDraft): Promise<GroupSet> => {
  const { data, error } = await supabase
    .from("group_sets")
    .update(patch)
    .eq("id", id)
    .select("*")
    .single();
  if (error) fail("Could not save the grouping", error);
  return data as GroupSet;
};

export const deleteGroupSet = async (id: string): Promise<void> => {
  const { error } = await supabase.from("group_sets").delete().eq("id", id);
  if (error) fail("Could not delete the grouping", error);
};

export const loadBoard = async (setId: string): Promise<Board> => {
  const { data, error } = await supabase.rpc("staff_group_board", { p_set_id: setId });
  if (error) fail("Could not load the groups", error);
  return data as Board;
};

export const createGroup = async (setId: string, name: string): Promise<GroupRow> => {
  const { data, error } = await supabase
    .from("groups")
    .insert({ set_id: setId, name: name.trim() })
    .select("*")
    .single();
  if (error) fail("Could not create the group", error);
  return data as GroupRow;
};

export const updateGroup = async (
  id: string,
  patch: Partial<Pick<GroupRow, "name" | "locked" | "topic_id">>,
): Promise<void> => {
  const { error } = await supabase.from("groups").update(patch).eq("id", id);
  if (error) fail("Could not save the group", error);
};

export const setAllLocked = async (setId: string, locked: boolean): Promise<void> => {
  const { error } = await supabase.from("groups").update({ locked }).eq("set_id", setId);
  if (error) fail("Could not lock the groups", error);
};

export const deleteGroup = async (id: string): Promise<void> => {
  const { error } = await supabase.from("groups").delete().eq("id", id);
  if (error) fail("Could not delete the group", error);
};

/** Every group in the grouping, and so every membership. Topics stay. */
export const clearGroups = async (setId: string): Promise<void> => {
  const { error } = await supabase.from("groups").delete().eq("set_id", setId);
  if (error) fail("Could not clear the groups", error);
};

/** Put a student in a group (null: take them out). By hand, so never auto. */
export const placeStudent = async (
  setId: string,
  studentId: string,
  groupId: string | null,
): Promise<void> => {
  if (groupId === null) {
    const { error } = await supabase
      .from("group_members")
      .delete()
      .eq("set_id", setId)
      .eq("student_id", studentId);
    if (error) fail("Could not remove them from the group", error);
    return;
  }
  const { error } = await supabase.from("group_members").upsert(
    {
      set_id: setId,
      student_id: studentId,
      group_id: groupId,
      auto_placed: false,
      joined_at: new Date().toISOString(),
    },
    { onConflict: "set_id,student_id" },
  );
  if (error) fail("Could not move them", error);
};

export const applyPlan = async (
  setId: string,
  plan: AssignPlan,
): Promise<{ created: number; placed: number }> => {
  const { data, error } = await supabase.rpc("staff_apply_groups", {
    p_set_id: setId,
    p_plan: plan,
  });
  if (error) fail("Could not place the students", error);
  return data as { created: number; placed: number };
};

export const applyTopics = async (
  setId: string,
  assign: Record<string, string | null>,
): Promise<number> => {
  const { data, error } = await supabase.rpc("staff_apply_topics", {
    p_set_id: setId,
    p_assign: assign,
  });
  if (error) fail("Could not assign the topics", error);
  return data as number;
};

export const createTopic = async (
  setId: string,
  topic: { title: string; description: string | null; max_groups: number | null; position: number },
): Promise<void> => {
  const { error } = await supabase.from("group_topics").insert({ set_id: setId, ...topic });
  if (error) fail("Could not add the topic", error);
};

export const updateTopic = async (
  id: string,
  patch: Partial<Pick<TopicRow, "title" | "description" | "max_groups" | "position">>,
): Promise<void> => {
  const { error } = await supabase.from("group_topics").update(patch).eq("id", id);
  if (error) fail("Could not save the topic", error);
};

export const deleteTopic = async (id: string): Promise<void> => {
  const { error } = await supabase.from("group_topics").delete().eq("id", id);
  if (error) fail("Could not delete the topic", error);
};

export const setStudentProfile = async (
  classId: string,
  studentId: string,
  profile: {
    gender?: string | null;
    country?: string | null;
    email?: string | null;
    attributes?: Record<string, string> | null;
  },
): Promise<void> => {
  const { error } = await supabase.rpc("staff_set_student_profile", {
    p_class_id: classId,
    p_student_id: studentId,
    p_gender: profile.gender === undefined ? null : profile.gender ?? "",
    p_country: profile.country === undefined ? null : profile.country ?? "",
    p_email: profile.email === undefined ? null : profile.email ?? "",
    p_attributes: profile.attributes ?? null,
  });
  if (error) fail("Could not save the student", error);
};

/** The optional half of a roster upload. See save_roster_details. */
export const saveRosterDetails = async (
  cohortId: string,
  rows: {
    student_id: string;
    email?: string | null;
    gender?: string | null;
    country?: string | null;
    attributes?: Record<string, string>;
  }[],
): Promise<RosterDetailsResult> => {
  const { data, error } = await supabase.rpc("save_roster_details", {
    p_cohort_id: cohortId,
    p_rows: rows,
  });
  if (error) fail("The class list uploaded, but its extra columns did not save", error);
  return data as RosterDetailsResult;
};

export interface RosterDetailsResult {
  emails: number;
  genders: number;
  countries: number;
  attributes: number;
}

// ---- students -------------------------------------------------------------

export interface StudentGroupSet {
  id: string;
  class_code: string;
  class_name: string;
  name: string;
  description: string | null;
  min_size: number;
  max_size: number;
  formation_mode: FormationMode;
  is_open: boolean;
  allow_leave: boolean;
  ask_gender: boolean;
  gender_options: string[];
  ask_country: boolean;
  /** Only filled when the question is being asked. */
  country_options: string[];
  topic_mode: TopicMode;
  topics_open: boolean;
  rank_count: number;
  my_group: {
    id: string;
    name: string;
    locked: boolean;
    members: string[];
    topic: { id: string; title: string; description: string | null } | null;
    choices: string[];
  } | null;
  groups: { id: string; name: string; locked: boolean; members: string[]; size: number }[];
  topics: {
    id: string;
    title: string;
    description: string | null;
    max_groups: number | null;
    taken: number;
  }[];
}

export interface StudentGroups {
  student: { student_id: string; name: string | null; has_gender: boolean; has_country: boolean };
  sets: StudentGroupSet[];
}

export interface StudentWho {
  studentId: string;
  name: string;
}

export const studentGroups = async (who: StudentWho): Promise<StudentGroups> => {
  const { data, error } = await supabase.rpc("student_groups", {
    p_student_id: who.studentId,
    p_name: who.name,
  });
  if (error) studentFail(error);
  return data as StudentGroups;
};

export const studentCreateGroup = async (who: StudentWho, setId: string, name: string) => {
  const { error } = await supabase.rpc("student_group_create", {
    p_student_id: who.studentId,
    p_name: who.name,
    p_set_id: setId,
    p_group_name: name,
  });
  if (error) studentFail(error);
};

export const studentJoinGroup = async (who: StudentWho, groupId: string) => {
  const { error } = await supabase.rpc("student_group_join", {
    p_student_id: who.studentId,
    p_name: who.name,
    p_group_id: groupId,
  });
  if (error) studentFail(error);
};

export const studentLeaveGroup = async (who: StudentWho, setId: string) => {
  const { error } = await supabase.rpc("student_group_leave", {
    p_student_id: who.studentId,
    p_name: who.name,
    p_set_id: setId,
  });
  if (error) studentFail(error);
};

export const studentSetGender = async (who: StudentWho, setId: string, gender: string) => {
  const { error } = await supabase.rpc("student_set_gender", {
    p_student_id: who.studentId,
    p_name: who.name,
    p_set_id: setId,
    p_gender: gender,
  });
  if (error) studentFail(error);
};

export const studentSetCountry = async (who: StudentWho, setId: string, country: string) => {
  const { error } = await supabase.rpc("student_set_country", {
    p_student_id: who.studentId,
    p_name: who.name,
    p_set_id: setId,
    p_country: country,
  });
  if (error) studentFail(error);
};

export const studentChooseTopic = async (who: StudentWho, setId: string, topicId: string | null) => {
  const { error } = await supabase.rpc("student_group_choose_topic", {
    p_student_id: who.studentId,
    p_name: who.name,
    p_set_id: setId,
    p_topic_id: topicId,
  });
  if (error) studentFail(error);
};

export const studentRankTopics = async (who: StudentWho, setId: string, topicIds: string[]) => {
  const { error } = await supabase.rpc("student_group_rank_topics", {
    p_student_id: who.studentId,
    p_name: who.name,
    p_set_id: setId,
    p_topic_ids: topicIds,
  });
  if (error) studentFail(error);
};
