import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CARD_PADDING_NO_HEADER } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Loader2, Plus, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { useActiveClass } from "@/lib/classContext";
import {
  createGroupSet,
  listGroupSets,
  loadBoard,
  type Board,
  type GroupSet,
} from "@/lib/api/groups";
import GroupBoard from "@/components/ta/groups/GroupBoard";
import GroupSettings from "@/components/ta/groups/GroupSettings";
import GroupTopics from "@/components/ta/groups/GroupTopics";

const SET_KEY = "ta_group_set";
const TAB_KEY = "ta_group_tab";

/**
 * Groups, for the class chosen on Home or in the switcher.
 *
 * A class can have several groupings — a project, then lab pairs — so the
 * first row is which one, and everything under it is that grouping: who is in
 * which group, its rules, and its topics. A new grouping starts hidden from
 * students and closed, so it can be set up before anybody sees it.
 */
const Groups = () => {
  const { toast } = useToast();
  const { activeClass, activeClassId } = useActiveClass();
  const [sets, setSets] = useState<GroupSet[]>([]);
  const [setId, setSetId] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(SET_KEY);
    } catch {
      return null;
    }
  });
  const [tab, setTab] = useState<string>(() => {
    try {
      return sessionStorage.getItem(TAB_KEY) ?? "groups";
    } catch {
      return "groups";
    }
  });
  const [board, setBoard] = useState<Board | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const remember = (key: string, value: string | null) => {
    try {
      if (value) sessionStorage.setItem(key, value);
      else sessionStorage.removeItem(key);
    } catch {
      // A private window: the choice is simply not remembered.
    }
  };

  const loadSets = useCallback(async () => {
    if (!activeClassId) {
      setSets([]);
      return;
    }
    try {
      const rows = await listGroupSets(activeClassId);
      setSets(rows);
      setSetId((current) => {
        const next = current && rows.some((s) => s.id === current) ? current : rows[0]?.id ?? null;
        remember(SET_KEY, next);
        return next;
      });
    } catch (e) {
      toast({
        title: "Could not load the groupings",
        description: e instanceof Error ? e.message : "Unexpected error.",
        variant: "destructive",
      });
    }
  }, [activeClassId, toast]);

  useEffect(() => {
    void loadSets();
  }, [loadSets]);

  const reload = useCallback(async () => {
    if (!setId) {
      setBoard(null);
      return;
    }
    setIsLoading(true);
    try {
      setBoard(await loadBoard(setId));
    } catch (e) {
      setBoard(null);
      toast({
        title: "Could not load the groups",
        description: e instanceof Error ? e.message : "Unexpected error.",
        variant: "destructive",
      });
    } finally {
      setIsLoading(false);
    }
  }, [setId, toast]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const choose = (id: string) => {
    setSetId(id);
    remember(SET_KEY, id);
  };

  const handleCreate = async () => {
    if (!activeClassId || !newName.trim()) return;
    setIsSaving(true);
    try {
      const created = await createGroupSet(activeClassId, { name: newName.trim() });
      setCreating(false);
      setNewName("");
      await loadSets();
      choose(created.id);
      // A new grouping has no rules yet, so that is where it opens.
      setTab("settings");
      remember(TAB_KEY, "settings");
    } catch (e) {
      toast({
        title: "Could not create the grouping",
        description: e instanceof Error ? e.message : "Unexpected error.",
        variant: "destructive",
      });
    } finally {
      setIsSaving(false);
    }
  };

  if (!activeClass) return null;

  const onSaved = async () => {
    await loadSets();
    await reload();
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {sets.map((s) => (
          <Button
            key={s.id}
            size="sm"
            variant={s.id === setId ? "default" : "outline"}
            onClick={() => choose(s.id)}
            className="gap-2"
          >
            {s.name}
            {!s.is_visible && (
              <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                hidden
              </Badge>
            )}
          </Button>
        ))}
        <Button size="sm" variant="ghost" onClick={() => setCreating(true)}>
          <Plus className="mr-1 h-4 w-4" />
          New grouping
        </Button>
        {board && (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => void reload()}
            disabled={isLoading}
            title="Read again — students may have joined since"
          >
            <RefreshCw className={cn("h-4 w-4", isLoading && "animate-spin")} />
          </Button>
        )}
      </div>

      {sets.length === 0 ? (
        <Card className="border-2 border-dashed">
          <CardContent className={cn(CARD_PADDING_NO_HEADER, "text-center")}>
            <p className="font-medium">No groupings in {activeClass.code} yet</p>
            <p className="mt-1 text-sm text-muted-foreground">
              A grouping is one way of splitting the class — a project, lab pairs.
              Give it rules, let students form groups or place them yourself, and
              share out topics.
            </p>
            <Button size="sm" className="mt-3" onClick={() => setCreating(true)}>
              <Plus className="mr-1 h-4 w-4" />
              New grouping
            </Button>
          </CardContent>
        </Card>
      ) : !board ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading…
        </div>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(v) => {
            setTab(v);
            remember(TAB_KEY, v);
          }}
        >
          <TabsList>
            <TabsTrigger value="groups">Groups</TabsTrigger>
            <TabsTrigger value="settings">Rules &amp; settings</TabsTrigger>
            <TabsTrigger value="topics">Topics</TabsTrigger>
          </TabsList>
          <TabsContent value="groups" className="mt-4">
            <GroupBoard board={board} classId={activeClass.id} onChanged={reload} />
          </TabsContent>
          <TabsContent value="settings" className="mt-4">
            <GroupSettings
              key={board.set.id}
              board={board}
              onSaved={onSaved}
              onDeleted={async () => {
                setSetId(null);
                remember(SET_KEY, null);
                await loadSets();
              }}
            />
          </TabsContent>
          <TabsContent value="topics" className="mt-4">
            <GroupTopics key={board.set.id} board={board} onChanged={onSaved} />
          </TabsContent>
        </Tabs>
      )}

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New grouping</DialogTitle>
            <DialogDescription>
              It starts hidden from students and closed, so you can set its rules
              first.
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            value={newName}
            maxLength={80}
            placeholder="Project 1"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleCreate();
            }}
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreating(false)}>
              Cancel
            </Button>
            <Button onClick={() => void handleCreate()} disabled={!newName.trim() || isSaving}>
              {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default Groups;
