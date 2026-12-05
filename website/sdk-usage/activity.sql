-- Read only the daily aggregate. Empty results mean the new report has not run yet.
WITH active AS (
  SELECT json_extract(report, '$.activity.endExclusive') AS end_exclusive_utc,
         json_extract(a.value, '$.channel') AS channel,
         json_extract(a.value, '$.days') AS days,
         json_extract(a.value, '$.activeInstallations') AS installations,
         json_extract(a.value, '$.repeatInstallations') AS repeat_installations
  FROM latest_report, json_each(report, '$.activity.active') AS a WHERE latest_report.id = 1
), retention AS (
  SELECT json_extract(r.value, '$.channel') AS channel,
         json_extract(r.value, '$.days') AS days,
         json_extract(r.value, '$.cohortStart') AS cohort_start,
         json_extract(r.value, '$.cohortEnd') AS cohort_end,
         json_extract(r.value, '$.eligibleInstallations') AS eligible,
         json_extract(r.value, '$.returningInstallations') AS returned,
         ROUND(100 * json_extract(r.value, '$.rate'), 1) AS return_pct
  FROM latest_report, json_each(report, '$.activity.returnWithin') AS r WHERE latest_report.id = 1
)
SELECT * FROM active LEFT JOIN retention USING(channel, days)
ORDER BY channel = 'combined' DESC, channel, days;
