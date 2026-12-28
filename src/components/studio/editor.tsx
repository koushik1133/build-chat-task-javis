"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ErrorState, Loading } from "@/components/ui/feedback";
import type { BusinessData } from "@/lib/studio/data-types";
import { getSite, type StudioSite } from "./api";
import { LegacyStudio } from "./legacy-studio";
import { SpecStudio } from "./spec-studio";

/** Loads a site and opens the editor that fits it. */
export function StudioEditor({ siteId, data, aiReady, canEdit }: { siteId: string; data: BusinessData; aiReady: boolean; canEdit: boolean }) {
  const [site, setSite] = useState<StudioSite | null>(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      setSite(await getSite(siteId));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [siteId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!site) {
    return error ? (
      <div className="mx-auto max-w-sm space-y-3 p-6 text-center">
        <ErrorState message={error} onRetry={() => void load()} />
        <Button asChild variant="ghost" size="sm" touch>
          <Link href="/build">Back to your sites</Link>
        </Button>
      </div>
    ) : (
      <Loading label="Opening your site…" />
    );
  }

  return site.spec ? (
    <SpecStudio key={`spec-${site.id}`} site={site} spec={site.spec} data={data} aiReady={aiReady} canEdit={canEdit} onSite={setSite} />
  ) : (
    <LegacyStudio key={`html-${site.id}`} site={site} data={data} aiReady={aiReady} canEdit={canEdit} onSite={setSite} />
  );
}
