import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Loader2, Plus, X } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { setStudentProfile, type BoardStudentRow } from "@/lib/api/groups";

interface StudentProfileDialogProps {
  student: BoardStudentRow | null;
  classId: string;
  /** The attribute columns this class already has, offered as fields. */
  attributeKeys: string[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}

/**
 * Correct what the rules know about one student.
 *
 * Uploads never overwrite a gender or email already on record, so a wrong one
 * is fixed here. Email, gender and country belong to the student, in every class;
 * attributes belong to this class only.
 */
const StudentProfileDialog = ({
  student,
  classId,
  attributeKeys,
  onClose,
  onSaved,
}: StudentProfileDialogProps) => {
  const { toast } = useToast();
  const [gender, setGender] = useState("");
  const [country, setCountry] = useState("");
  const [email, setEmail] = useState("");
  const [attrs, setAttrs] = useState<[string, string][]>([]);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!student) return;
    setGender(student.gender ?? "");
    setCountry(student.country ?? "");
    setEmail(student.email ?? "");
    const have = student.attributes ?? {};
    const keys = [...new Set([...attributeKeys, ...Object.keys(have)])];
    setAttrs(keys.map((k) => [k, have[k] ?? ""]));
  }, [student, attributeKeys]);

  const save = async () => {
    if (!student) return;
    setIsSaving(true);
    try {
      await setStudentProfile(classId, student.student_id, {
        gender: gender.trim() || null,
        country: country.trim() || null,
        email: email.trim() || null,
        attributes: Object.fromEntries(attrs.filter(([k, v]) => k.trim() && v.trim())),
      });
      await onSaved();
      onClose();
    } catch (e) {
      toast({
        title: "Could not save",
        description: e instanceof Error ? e.message : "Unexpected error.",
        variant: "destructive",
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={student !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{student?.name ?? student?.student_id}</DialogTitle>
          <DialogDescription>
            {student?.student_id} · {student?.cohort}. Only staff see these; students
            see each other's names and nothing else.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="sp-gender">Gender</Label>
              <Input id="sp-gender" value={gender} maxLength={40}
                onChange={(e) => setGender(e.target.value)} placeholder="Not recorded" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sp-country">Country</Label>
              <Input id="sp-country" value={country} maxLength={60}
                onChange={(e) => setCountry(e.target.value)} placeholder="Not recorded" />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="sp-email">Email</Label>
              <Input id="sp-email" type="email" value={email}
                onChange={(e) => setEmail(e.target.value)} placeholder="Not recorded" />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Attributes in this class</Label>
            {attrs.map(([k, v], i) => (
              <div key={i} className="flex gap-2">
                <Input value={k} placeholder="Column, e.g. Programme" maxLength={60} className="w-2/5"
                  onChange={(e) => setAttrs(attrs.map((a, j) => (j === i ? [e.target.value, a[1]] : a)))} />
                <Input value={v} placeholder="Value" maxLength={200}
                  onChange={(e) => setAttrs(attrs.map((a, j) => (j === i ? [a[0], e.target.value] : a)))} />
                <Button size="icon" variant="ghost" aria-label="Remove"
                  onClick={() => setAttrs(attrs.filter((_, j) => j !== i))}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <Button size="sm" variant="ghost" onClick={() => setAttrs([...attrs, ["", ""]])}>
              <Plus className="mr-1 h-4 w-4" />
              Add an attribute
            </Button>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => void save()} disabled={isSaving}>
            {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default StudentProfileDialog;
