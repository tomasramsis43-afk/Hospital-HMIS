export function assertValidTimeZone(timeZone: string): void {
  new Intl.DateTimeFormat("en-CA", { timeZone });
}

export function hospitalDate(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
