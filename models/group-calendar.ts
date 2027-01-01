// SQL expressions for a group aliased as g. Compare instants, even when
// the same local time occurs twice during the autumn clock change.
export const fitsFirstWindowSQL = `EXISTS (
  SELECT 1 FROM generate_series(0, 7) AS days(n)
  CROSS JOIN LATERAL (
    SELECT (COALESCE(g.started_at, statement_timestamp()) AT TIME ZONE g.timezone)::date + n AS day
  ) candidate
  WHERE extract(dow FROM day) = g.window_start_dow
    AND ((day + make_time(g.window_start_hour, 0, 0)) AT TIME ZONE g.timezone)
        >= COALESCE(g.started_at, statement_timestamp())
    AND ((day + 4)::timestamp AT TIME ZONE g.timezone) <= g.ends_at - interval '48 hours'
)`;

export const acceptsMembersSQL = `g.ends_at > statement_timestamp()
  AND (g.status = 'active' OR (g.status = 'draft' AND ${fitsFirstWindowSQL}))`;

// Count whole local fortnights. The date difference gives a candidate
// boundary. PostgreSQL resolves ambiguous local times to standard time.
export const firstEligibleCycleSQL = `CASE WHEN g.status = 'draft' THEN 1 ELSE (
  SELECT 2 + periods - CASE
    WHEN periods > 0 AND activation_time < ((local_start + periods * interval '14 days') AT TIME ZONE g.timezone)
    THEN 1 ELSE 0 END
  FROM (SELECT g.started_at AT TIME ZONE g.timezone AS local_start) origin
  CROSS JOIN LATERAL (
    SELECT ((activation_time AT TIME ZONE g.timezone)::date - local_start::date) / 14 AS periods
  ) estimate
) END`;
