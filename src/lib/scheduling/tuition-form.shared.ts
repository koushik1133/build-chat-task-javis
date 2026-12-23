/** Client safe, and free of the input rules so a screen can use it. */

/** The first day the form offers: the one in use while billing runs, else today, so time it was off is not billed by default. */
export function tuitionFormStart(settings: { on: boolean; start_date: string } | null, today: string): string {
  return settings?.on ? settings.start_date : today;
}
