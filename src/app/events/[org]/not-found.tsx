import { CalendarX } from "lucide-react";

export default function EventNotFound() {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center px-4 py-16 text-center">
      <CalendarX className="h-10 w-10 text-muted-foreground" aria-hidden />
      <h1 className="mt-4 text-xl font-semibold">Event not found</h1>
      <p className="mt-2 text-sm text-muted-foreground">The link may be mistyped, or the event is no longer listed.</p>
    </div>
  );
}
