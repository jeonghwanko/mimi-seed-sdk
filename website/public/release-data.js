const strings = v => Array.isArray(v) && v.every(x => typeof x === "string");
const severities = ["blocker", "warning", "info"];

export function parseReport(buffer, ko) {
  // Windows PowerShell redirects native stdout as UTF-16LE. Newer shells use UTF-8.
  const bytes = new Uint8Array(buffer);
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : "utf-8";
  const data = JSON.parse(new TextDecoder(encoding, { fatal: true }).decode(bytes));
  const ids = data?.identifiers;
  if (!strings(data?.platforms) || !data.platforms.every(p => ["ios", "android"].includes(p))
    || !strings(ids?.androidPackageNames) || !strings(ids?.iosBundleIds)
    || !strings(data.coverage?.unresolved) || !strings(data.coverage?.requiresStoreConnection)
    || typeof data.checkedAt !== "string" || !Number.isFinite(Date.parse(data.checkedAt))
    || !Array.isArray(data.findings) || data.findings.length > 2000) throw Error("report");
  const findings = data.findings.map(f => {
    const copy = ko && f.ko ? f.ko : f;
    if (!severities.includes(f.severity) || !/^[A-Z0-9_]{1,120}$/.test(f.code)
        || typeof f.code !== "string" || typeof copy.title !== "string" || typeof copy.detail !== "string")
      throw Error("finding");
    const action = copy.action ?? f.action;
    return { severity: f.severity, code: f.code, title: copy.title, detail: copy.detail,
      action: typeof action === "string" ? action : "", file: typeof f.file === "string" ? f.file : "" };
  }).sort((a,b) => severities.indexOf(a.severity) - severities.indexOf(b.severity));
  for (const key of severities) {
    if (data.counts?.[key] !== findings.filter(f => f.severity === key).length) throw Error("count");
  }
  // Never retain projectPath or arbitrary extra fields from the imported file.
  return { names: [...new Set([...ids.androidPackageNames, ...ids.iosBundleIds])],
    platforms: data.platforms, checkedAt: data.checkedAt, findings, unresolved: data.coverage.unresolved,
    storeChecks: data.coverage.requiresStoreConnection };
}

export function status(report) {
  if (report.findings.some(f => f.severity === "blocker")) return "blocker";
  if (!report.platforms.length || !report.names.length || !report.findings.length || report.unresolved.length)
    return "unknown";
  return report.findings.some(f => f.severity === "warning") ? "warning" : "info";
}

// Compare user-provided candidate, CI and store evidence. This cannot establish ancestry or rollout.
export function compare({ candidate, built, artifact, store }) {
  const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
  if (!candidate || !built || !artifact || !store) return "missing";
  if (!sha.test(candidate) || !sha.test(built)) return "invalid";
  if (candidate.toLowerCase() !== built.toLowerCase()) return "commit";
  return artifact === store ? "match" : "build";
}

export function calendar(date, uid, now) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date))
      || new Date(date).toISOString().slice(0,10) !== date) throw Error("date");
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Mimi Seed//Release Desk//EN", "BEGIN:VEVENT",
    "UID:" + uid + "@mimi-seed.oddbout.com", "DTSTAMP:" + stamp,
    "DTSTART;VALUE=DATE:" + date.replaceAll("-", ""), "SUMMARY:Mimi Seed - Release Doctor",
    "DESCRIPTION:npx mimi-seed check --local", "BEGIN:VALARM", "TRIGGER:-P1D", "ACTION:DISPLAY",
    "DESCRIPTION:Run Release Doctor", "END:VALARM", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
}
