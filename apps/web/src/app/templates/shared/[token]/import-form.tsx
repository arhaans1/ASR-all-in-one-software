"use client";

import { Download } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { importSharedSnapshotAction } from "@/app/permission-actions";
import { Button, Label, Select } from "@/components/ui";

export function ImportSharedTemplate({ token, agencies }: { token: string; agencies: { id: string; name: string }[] }) {
  const [agency, setAgency] = useState(agencies[0]!.id);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  return (
    <form
      className="mt-5 space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const res = await importSharedSnapshotAction(agency, token);
          if (!res.ok) return void setError(res.error);
          toast.success("Template imported.");
          router.push(`/agency/${agency}/templates`);
        });
      }}
    >
      {agencies.length > 1 ? (
        <div>
          <Label htmlFor="import-agency">Import into</Label>
          <Select id="import-agency" value={agency} onChange={(e) => setAgency(e.target.value)}>
            {agencies.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </div>
      ) : (
        <p className="text-sm text-muted">Imports into {agencies[0]!.name}.</p>
      )}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={busy} className="w-full">
        <Download /> Import template
      </Button>
    </form>
  );
}
