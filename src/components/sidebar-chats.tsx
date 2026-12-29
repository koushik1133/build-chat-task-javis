"use client";

import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { NavLink } from "@/components/nav-link";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { cn, timeAgo } from "@/lib/utils";
import { refreshChats } from "@/lib/nav/shell-store";
import type { ShellChat } from "@/lib/nav/shell-types";

/**
 * Delete one chat and read the list again. Null when it is gone (also when somebody else had already deleted it),
 * else what to tell the person.
 */
export async function deleteChat(id: string): Promise<string | null> {
  const res = await fetch(`/api/chats/${id}`, { method: "DELETE" }).catch(() => null);
  if (!res) return "Could not delete the chat. Check your connection and try again.";
  if (!res.ok && res.status !== 404) return res.status === 403 ? "You do not have permission to delete chats." : "Could not delete the chat. Please try again.";
  await refreshChats();
  return null;
}

/** One chat: the link, and beside it (not inside it) the delete button. The button always shows on touch screens. */
export function ChatRow({ chat, active, canDelete, busy, onNavigate, onDelete }: { chat: ShellChat; active: boolean; canDelete: boolean; busy: boolean; onNavigate?: () => void; onDelete: () => void }) {
  return (
    <li className="group relative">
      <NavLink
        href={`/chat/${chat.id}`}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cn(
          "block rounded-lg px-2.5 py-2 text-xs transition-colors duration-150",
          canDelete && "pe-11",
          active ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
        )}
      >
        <div className="truncate font-medium">{chat.title}</div>
        <div className="mt-0.5 text-[10px] opacity-60">{timeAgo(chat.updated_at)}</div>
      </NavLink>
      {canDelete && (
        <button
          type="button"
          onClick={onDelete}
          disabled={busy}
          aria-label={`Delete chat ${chat.title}`}
          title="Delete chat"
          className="absolute inset-y-0 end-0 inline-flex w-10 items-center justify-center rounded-lg text-muted-foreground transition-opacity hover:text-destructive focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:focus-visible:opacity-100 [@media(hover:hover)]:group-hover:opacity-100"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
        </button>
      )}
    </li>
  );
}

export function SidebarChats({ chats, canEdit, onNavigate }: { chats: ShellChat[]; canEdit: boolean; onNavigate?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const confirm = useConfirm();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function remove(chat: ShellChat) {
    const ok = await confirm({ title: "Delete this chat?", body: `“${chat.title}” and all its messages are deleted for everyone in this workspace. This cannot be undone.`, confirmLabel: "Delete chat", tone: "danger" });
    if (!ok) return;
    setBusyId(chat.id);
    setError(null);
    const problem = await deleteChat(chat.id);
    setBusyId(null);
    if (problem) setError(problem);
    else if (pathname === `/chat/${chat.id}`) router.replace("/chat");
  }

  return (
    <>
      {error && <p role="alert" className="mb-1 px-2 text-xs text-destructive">{error}</p>}
      {chats.length === 0 ? (
        <p className="px-2 text-xs text-muted-foreground">No chats yet.</p>
      ) : (
        <ul>
          {chats.map((c) => (
            <ChatRow key={c.id} chat={c} active={pathname === `/chat/${c.id}`} canDelete={canEdit} busy={busyId === c.id} onNavigate={onNavigate} onDelete={() => void remove(c)} />
          ))}
        </ul>
      )}
    </>
  );
}
