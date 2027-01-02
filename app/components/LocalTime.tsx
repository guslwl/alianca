"use client";
import { useHydrated } from "@/app/(auth)/useHydrated";
export function LocalTime({
  date,
  dayOnly = false,
}: {
  date: Date;
  dayOnly?: boolean;
}) {
  const hydrated = useHydrated();
  return (
    <time dateTime={date.toISOString()}>
      {date.toLocaleString("pt-BR", {
        dateStyle: "long",
        timeStyle: dayOnly ? undefined : "short",
        timeZone: hydrated ? undefined : "UTC",
      })}
      {!hydrated && !dayOnly ? " UTC" : ""}
    </time>
  );
}
