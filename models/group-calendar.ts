// SQL expressions for a group aliased as g. Compare instants, even when
// the same local time occurs twice during the autumn clock change.
export const firstWindowCandidatesSQL = `
  SELECT
    day,
    (day + make_time(g.window_start_hour, 0, 0)) AT TIME ZONE g.timezone AS opens_at,
    (day + 3)::timestamp AT TIME ZONE g.timezone AS closes_at,
    (day + 4)::timestamp AT TIME ZONE g.timezone AS grace_ends_at
  FROM generate_series(0, 7) AS days(n)
  CROSS JOIN LATERAL (
    SELECT (COALESCE(g.started_at, statement_timestamp()) AT TIME ZONE g.timezone)::date + n AS day
  ) candidate
  WHERE extract(dow FROM day) = g.window_start_dow
    AND ((day + make_time(g.window_start_hour, 0, 0)) AT TIME ZONE g.timezone)
        >= COALESCE(g.started_at, statement_timestamp())
    AND ((day + 4)::timestamp AT TIME ZONE g.timezone) <= g.ends_at - interval '48 hours'
`;

export const fitsFirstWindowSQL = `EXISTS (${firstWindowCandidatesSQL})`;

export const acceptsMembersSQL = `g.ends_at > statement_timestamp()
  AND (g.status = 'active' OR (g.status = 'draft' AND ${fitsFirstWindowSQL}))`;

// Count whole local fortnights from started_at (standalone expression used in
// calendar boundary tests and as a fallback when cycle #1 is not present).
export const firstEligibleCycleSQL = `CASE WHEN g.status = 'draft' THEN 1 ELSE (
  SELECT 2 + periods - CASE
    WHEN periods > 0 AND activation_time < ((local_start + periods * interval '14 days') AT TIME ZONE g.timezone)
    THEN 1 ELSE 0 END
  FROM (SELECT g.started_at AT TIME ZONE g.timezone AS local_start) origin
  CROSS JOIN LATERAL (
    SELECT ((activation_time AT TIME ZONE g.timezone)::date - local_start::date) / 14 AS periods
  ) estimate
) END`;

// Anchors late-joiner eligibility directly to cycle #1's opens_at in check_in_cycles,
// ensuring activation after cycle N closes and before cycle N+1 opens grants cycle N+1.
export const firstEligibleCycleForGroupSQL = `CASE WHEN g.status = 'draft' THEN 1 ELSE COALESCE((
  SELECT GREATEST(2, 1 + periods + CASE
    WHEN activation_time >= (((c1_day + periods * 14) + make_time(g.window_start_hour, 0, 0)) AT TIME ZONE g.timezone)
    THEN 1 ELSE 0 END)
  FROM (
    SELECT (c1.opens_at AT TIME ZONE g.timezone)::date AS c1_day
    FROM check_in_cycles c1
    WHERE c1.group_id = g.id AND c1.cycle_number = 1
  ) origin
  CROSS JOIN LATERAL (
    SELECT GREATEST(0, ((activation_time AT TIME ZONE g.timezone)::date - c1_day) / 14) AS periods
  ) estimate
), ${firstEligibleCycleSQL}) END`;
