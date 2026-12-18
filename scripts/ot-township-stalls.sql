-- Private operator view. Pass a bounded completed interval in UTC (psql -v start_utc=... -v end_utc=...). No row-level export.
WITH totals AS (
 SELECT coalesce(township_slug,'unmeasured') AS township,window_status,
 count(*) AS completed,count(*) FILTER (WHERE allow_checkout) AS offers,
 count(*) FILTER (WHERE outcome_code='supportive' AND NOT allow_checkout) AS supportive_held,
 count(*) FILTER (WHERE outcome_code='insufficient_evidence') AS insufficient,
 count(*) FILTER (WHERE outcome_code='unsupported_property') AS unsupported
 FROM public.ot_free_check_completion
 WHERE completed_at >= :'start_utc'::timestamptz AND completed_at < :'end_utc'::timestamptz
 AND :'end_utc'::timestamptz <= now() AND :'end_utc'::timestamptz - :'start_utc'::timestamptz BETWEEN interval '1 day' AND interval '93 days'
 GROUP BY 1,2
)
SELECT *, CASE WHEN window_status='unknown' THEN NULL ELSE window_status='open' END AS known_open,
 round(100.0*offers/completed,1) AS offer_pct
 FROM totals WHERE completed>=5 ORDER BY completed DESC,township,window_status;
-- Cells under 5 omitted, not zero. These are completed requests, not unique visitors or sales.
