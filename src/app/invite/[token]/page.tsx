import type { Metadata } from "next";
import { cache } from "react";
import { createHash } from "crypto";
import Link from "next/link";
import { PublicI18n } from "@/components/i18n/public-i18n";
import { queryOne } from "@/lib/dsql";
import { getPublicT } from "@/lib/i18n/public-server";
import { getServerSession } from "@/lib/supabase/server";
import { JoinWorkspaceButton } from "./join-button";

type Props = {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ lang?: string | string[] }>;
};

const firstParam = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** Locale from the inviting workspace's default (`?lang=` / cookie / Accept-Language still win as usual). */
const inviteI18n = cache(async (token: string, lang: string | undefined) => {
  const org = /^[a-f0-9]{64}$/.test(token)
    ? await queryOne<{ owner_user_id: string }>(
        `SELECT o.owner_user_id FROM memberships m JOIN organizations o ON o.id = m.org_id
          WHERE m.invite_token_hash = $1 AND m.status = 'invited'`,
        [createHash("sha256").update(token).digest("hex")]
      ).catch(() => null)
    : null;
  return getPublicT({ lang, dataId: org?.owner_user_id ?? null });
});

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const i18n = await inviteI18n(token, firstParam(sp.lang));
  return { title: i18n.t("public.invite.metaTitle"), robots: { index: false, follow: false } };
}

export default async function InvitePage({ params, searchParams }: Props) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const [session, i18n] = await Promise.all([getServerSession(), inviteI18n(token, firstParam(sp.lang))]);
  const { t } = i18n;
  const nextPath = `/invite/${encodeURIComponent(token)}`;

  return (
    <PublicI18n i18n={i18n}>
      <main className="flex min-h-[100dvh] items-center justify-center bg-background px-4">
        <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 shadow-sm">
          <h1 className="text-lg font-semibold tracking-tight">{t("public.invite.title")}</h1>
          <p className="mt-2 break-words text-sm text-muted-foreground">
            {session
              ? t("public.invite.signedIn", { email: session.user.email ?? t("public.invite.thisAccount") })
              : t("public.invite.signedOut")}
          </p>
          <div className="mt-6">
            {session ? (
              <JoinWorkspaceButton token={token} />
            ) : (
              <Link
                href={`/login?next=${encodeURIComponent(nextPath)}`}
                className="inline-flex h-9 items-center justify-center rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                {t("public.invite.signIn")}
              </Link>
            )}
          </div>
        </div>
      </main>
    </PublicI18n>
  );
}
