import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { calendar, compare, parseReport, status } from "./public/release-data.js";

const fixture = {
  platforms:["android"], checkedAt:"2026-05-01T01:00:00Z",
  identifiers:{ androidPackageNames:["com.example.demo"], iosBundleIds:[] },
  projectPath:"local-only", coverage:{ unresolved:[], requiresStoreConnection:["rollout"] },
  counts:{ blocker:0, warning:0, info:1 },
  findings:[{ severity:"info", code:"ANDROID_PACKAGE_FOUND", title:"Found", detail:"OK",
    ko:{ title:"확인", detail:"정상" } }],
};
const read = data => parseReport(Buffer.from(JSON.stringify(data)), false);

test("Release Doctor JSON keeps localized findings but discards the source path", () => {
  const report = read(fixture);
  assert.equal(report.findings[0].title, "Found");
  assert.equal(status(report), "info");
  assert.ok(!JSON.stringify(report).includes("local-only"));
  const windows = Buffer.from("\ufeff" + JSON.stringify(fixture),"utf16le");
  assert.equal(parseReport(windows,true).findings[0].title,"확인");
});
test("Invalid input, unsupported severities and count mismatches fail closed", () => {
  for (const data of [null, {}, {...fixture, findings:[]}, {...fixture, findings:[{severity:"ready"}]}])
    assert.throws(() => read(data));
});
test("Unresolved coverage and missing project evidence cannot produce a clean status", () => {
  const report = read(fixture);
  assert.equal(status({...report, names:[]}),"unknown");
  assert.equal(status({...report, platforms:[]}),"unknown");
  report.unresolved.push("TARGET_SDK_UNRESOLVED");
  assert.equal(status(report),"unknown");
  report.findings.push({severity:"blocker"});
  assert.equal(status(report),"blocker");
});
test("Check both commit and artifact pairs without shortening IDs", () => {
  const data = {candidate:"a".repeat(40),built:"A".repeat(40),artifact:"12",store:"12"};
  assert.equal(compare(data),"match");
  assert.equal(compare({...data,store:"13"}),"build");
  assert.equal(compare({...data,built:"b".repeat(40)}),"commit");
  assert.equal(compare({...data,built:"abc"}),"invalid");
  assert.equal(compare({...data,candidate:""}),"missing");
});
test("Calendar uses an all-day date and a one-day alarm", () => {
  assert.throws(() => calendar("2027-02-31","example",new Date()));
  const file = calendar("2027-02-28","example",new Date());
  assert.match(file,/DTSTART;VALUE=DATE:20270228\r\n/);
  assert.match(file,/TRIGGER:-P1D\r\n/);
});
test("Both homepages include desk, licensing and real SDK guide destinations", () => {
  for (const locale of ["", "en/"]) {
    const html = readFileSync(new URL("./public/" + locale + "index.html",import.meta.url),"utf8");
    for (const id of ["desk","import","notice","workspace","license"])
      assert.equal(html.split('id="' + id + '"').length,2);
    assert.match(html,/href="mailto:/);
    assert.match(html,/type="module" src="\/desk.js"/);
    for (const [,path] of html.matchAll(/blob\/main\/(docs\/user-guide\/[^"]+\.md)"/g))
      assert.ok(readFileSync(new URL("../" + path,import.meta.url)).length);
  }
});
