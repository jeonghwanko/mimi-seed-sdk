import { parseReport, compare, status, calendar } from "./release-data.js";

const ko = document.documentElement.lang === "ko";
const t = (a,b) => ko ? a : b;
const esc = s => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const $ = id => document.getElementById(id);
const workspace = $("workspace");
const names = {
  blocker: t("출시 차단","Blocked"), warning: t("주의","Warning"),
  unknown: t("확인 필요","Incomplete"), info: t("정보","Info"),
};
const labels = { ...names, info: t("로컬 차단 없음","No local blockers") };
const tabs = [t("점검 결과","Findings"), t("버전 대조","Build match"),
  t("검토 기록","Review log"), t("공지와 답변","Updates")];
const match = {
  missing: t("비교할 값을 모두 입력하세요.","Complete all four fields."),
  invalid: t("전체 커밋 SHA를 사용하세요. 40자 또는 64자의 16진수가 필요합니다.","Use full 40 or 64 digit hex commit IDs."),
  commit: t("두 커밋이 다릅니다. CI에서 빌드한 소스를 확인하세요.","Commits differ. Check the CI source."),
  build: t("빌드 번호가 다릅니다. 스토어에서 대상을 다시 확인하세요.","Build numbers differ. Check the target in the store."),
  match: t("입력한 커밋과 빌드 번호가 각각 일치합니다.","Both pairs of values match."),
};
const sampleLabel = t("샘플","Sample");
function entry(report, title, sample = false) {
  return { ...report, title, sample, logs: [], fields: {} };
}
const samples = [
  entry({ platforms:["android"], names:["Pocket Garden"], unresolved:[], findings:[
    { severity:"blocker", code:"TARGET_SDK_BELOW_MINIMUM", file:"app/build.gradle.kts",
      title:t("Target API가 제출 기준보다 낮습니다","Target API is below the submission minimum"),
      detail:t("앱 모듈의 targetSdk 설정을 확인하세요.","Check targetSdk in the app module."),
      action:t("지원하는 API 수준으로 올린 뒤 기기에서 테스트하고 다시 점검하세요.","Raise the target, test on a device and rerun the check.") },
  ] }, "Pocket Garden", true),
  entry({ platforms:["ios"], names:["Orbit Notes"], unresolved:[], findings:[
    { severity:"info", code:"IOS_BUNDLE_ID_FOUND", file:"app.json",
      title:t("iOS 앱 식별자를 찾았습니다","Found an iOS bundle identifier"),
      detail:t("App Store Connect에서 업로드된 빌드를 확인하세요.","Check your uploaded build in App Store Connect.") },
  ] }, "Orbit Notes", true),
  entry({ platforms:["android","ios"], names:["Daylight"], unresolved:["TARGET_SDK_UNRESOLVED"], findings:[
    { severity:"warning", code:"TARGET_SDK_UNRESOLVED", file:"android/app/build.gradle",
      title:t("Target API 값을 확인할 수 없습니다","Unresolved target API"),
      detail:t("설정에 변수가 사용되었습니다.","The build uses a variable."),
      action:t("실제 빌드 설정을 확인하세요.","Check the resolved build configuration.") },
  ] }, "Daylight", true),
];
const sha = "acb01234".repeat(5);
Object.assign(samples[1].fields, { candidate:sha, built:sha, artifact:"42", store:"42",
  version:"1.4.0", issue:"LOGIN-7", fixId:"LOGIN-7", change:t("로그인 중 멈추는 문제를 해결했습니다.","Fixed a freeze during sign-in.") });
const imports = [];
let apps = samples, current = samples[0], tab = 0;
const badge = (type, label) => `<span class="badge ${type}">${label}</span>`;
const field = (key, label, type = "text") => `<label>${label}
  <input type="${type}" name="${key}" maxlength="${key === "change" ? 400 : 80}" value="${esc(current.fields[key])}" autocomplete="off"></label>`;
const button = (id, text) => `<button type="button" id="${id}" class="control">${text}</button>`;
const stamp = iso => new Date(iso).toLocaleString(ko ? "ko-KR" : "en-US");
const state = () => compare(current.fields);
const platform = app => app.platforms.map(p => p === "ios" ? "iOS" : "Android").join(" + ") || "—";

function findings() {
  const f = current.findings;
  return `<div class="stats">${["blocker","warning","info"].map(k =>
    `<span>${names[k]} <strong>${f.filter(x => x.severity === k).length}</strong></span>`).join("")}</div>
    ${current.unresolved.length ? `<p>${t("미확인","Unresolved")} · ${esc(current.unresolved.join(", "))}</p>` : ""}
    ${f.map((item,index) => `<details ${index === 0 ? "open" : ""}>
      <summary>${badge(item.severity,names[item.severity])} ${esc(item.title)}</summary>
      <code>${esc(item.code)} ${esc(item.file)}</code><p>${esc(item.detail)}</p>
      ${item.action ? `<p><strong>${t("권장 조치","Next step")}</strong> · ${esc(item.action)}</p>` : ""}
    </details>`).join("")}
    <p class="muted">${t("로컬 점검만으로는 스토어 승인 여부를 알 수 없습니다. 등록정보, 업로드, 심사와 배포 상태는 스토어에서 확인하세요.","Local checks cannot predict approval. Check listings, uploads, review and rollout in the store.")}</p>
    <div class="actions">${field("date",t("다음 정책 점검일","Next policy check"),"date")}
      ${button("calendar",t("캘린더에 추가 (.ics)","Add to calendar (.ics)"))}</div>
    <small>${t("일정 파일을 캘린더에 가져오세요. 하루 전 알림은 캘린더 설정에 따라 달라집니다.","Import the file into your calendar. The one-day reminder depends on calendar settings.")}</small>`;
}

function build() {
  return `<p>${t("배포 후보와 CI의 전체 커밋 SHA를 대조합니다. 실행 번호 대신 실제 산출물의 빌드 번호를 쓰세요.","Compare full commit IDs. Use the artifact’s build number, not the CI run number.")}</p>
    <div class="fields">${field("candidate",t("배포 후보 · git rev-parse HEAD","Candidate · git rev-parse HEAD"))}
      ${field("built",t("CI에서 빌드한 커밋","Commit built by CI"))}
      ${field("artifact",t("산출물 빌드 번호","Artifact build number"))}
      ${field("store",t("스토어 빌드 번호","Store build number"))}</div>
    <p class="result" id="comparison" role="status"></p>
    <p class="muted">${t("입력값만 비교합니다. Git 이력과 스토어 배포 여부는 직접 확인하세요.","Only the entered values are compared. Verify Git history and rollout separately.")}</p>`;
}

function review() {
  return `<p>${t("이 탭에서 작성한 검토 메모입니다. 팀 인증이나 실제 출시 승인은 처리하지 않습니다.","Local review notes only. This does not authenticate reviewers or authorize releases.")}</p>
    <div class="fields">${field("client", t("고객사 또는 프로젝트","Client or project"))}
      ${field("reviewer",t("검토자 별칭","Reviewer alias"))}</div>
    <label>${t("검토 의견","Recommendation")}
      <select name="decision">${[t("검토 중","Pending"),t("수정 요청","Changes requested"),t("출시 권장","Recommend release")]
        .map(label => `<option ${current.fields.decision === label ? "selected" : ""}>${label}</option>`).join("")}</select></label>
    ${field("note",t("검토 메모","Review note"))}
    <div class="actions">${button("record",t("검토 기록 추가","Add review note"))}
      ${button("export",t("앱 보고서 저장 (.txt)","Export app report (.txt)"))}</div>
    <small>${t("파일에는 선택한 앱의 이름, 점검 코드, 버전 대조 결과와 검토 기록이 포함됩니다. 공유 전 내용을 확인하세요.","Includes this app name, finding codes, comparison and recorded notes. Check the file before sharing.")}</small>
    <ol class="records">${current.logs.map(line => `<li>${esc(line)}</li>`).join("")}</ol>`;
}

function updates() {
  return `<p>${t("리뷰에 연결한 이슈 번호와 수정한 이슈 번호를 입력하세요. Orbit Notes 샘플에서 일치하는 예시를 볼 수 있습니다.","Enter the issue ID linked to the review and the ID fixed in this build. Try Orbit Notes for a matching example.")}</p>
    <div class="fields">${field("issue",t("리뷰의 이슈 번호","Review issue ID"))}
      ${field("fixId",t("수정한 이슈 번호","Fixed issue ID"))}</div>
    ${field("version",t("사용자에게 보이는 버전","Release version"))}
    ${field("change",t("고객에게 안내할 변경 사항","What changed for customers"))}
    <label class="verify"><input type="checkbox" name="live" ${current.fields.live ? "checked" : ""}>
      ${t("해당 수정이 이 버전에 포함됐고 고객이 업데이트할 수 있음을 확인했습니다.","I verified that this version includes the fix and is available to customers.")}</label>
    <label>${t("공지 및 리뷰 답변 초안","Announcement and reply drafts")}<textarea id="draft" rows="7" readonly></textarea></label>
    <div class="actions">${button("save",t("초안 저장","Save drafts"))}
      <a href="https://github.com/jeonghwanko/mimi-seed-sdk/blob/main/docs/user-guide/social${ko ? ".ko" : ""}.md">${t("SDK로 소셜 채널에 게시하기","Post with the SDK")} ↗</a></div>
    <small>${t("이 페이지에서는 게시하거나 전송하지 않습니다.","Nothing is posted or sent from this page.")}</small>`;
}

function refresh() {
  const f = current.fields;
  if ($("comparison")) $("comparison").textContent = match[state()];
  if (!$("draft")) return;
  const ready = state() === "match" && status(current) === "info" && f.live &&
    f.version && f.change && f.issue && f.issue === f.fixId;
  $("draft").value = ready
    ? t(`[공지] ${current.title} ${f.version} 업데이트\n${f.change}\n\n[리뷰 답변] 알려주셔서 감사합니다. ${f.version} 버전에서 ${f.change} 업데이트 후에도 문제가 이어지면 알려주세요.`,
        `[Update] ${current.title} ${f.version}\n${f.change}\n\n[Reply] Thanks for reporting this. In version ${f.version} we made this change — ${f.change} Please let us know if it persists after updating.`)
    : t("로컬 점검의 차단·주의·미확인 항목을 해결하고 버전을 대조하세요. 두 이슈 번호가 같고 모든 입력과 배포 확인이 완료되면 초안을 만듭니다.",
        "Resolve blockers, warnings and unknowns, then match both pairs in Build match. Complete all fields with matching issue IDs and confirm availability to see drafts.");
  $("save").disabled = !ready;
}

function render(focus) {
  $("notice").textContent = "";
  workspace.innerHTML = `<aside>
    <div class="toggle">${[samples,imports].map((list,i) =>
      `<button data-list="${i}" aria-pressed="${apps === list}">${i ? t("내 앱","My apps") : sampleLabel} · ${list.length}</button>`).join("")}</div>
    ${apps.map((app,i) => `<button data-app="${i}" aria-pressed="${app === current}">
      <strong>${esc(app.title)}</strong><small>${platform(app)}${app.sample ? "" : " · " + stamp(app.checkedAt)}</small>${badge(status(app), labels[status(app)])}</button>`).join("")}
    ${apps === imports ? button("remove",t("선택한 결과 지우기","Remove selected report")) : ""}
    </aside>
    <div class="panel">
      <small>${current.sample ? sampleLabel : stamp(current.checkedAt)} · ${platform(current)}</small>
      <h3>${esc(current.title)}</h3>
      ${!current.sample ? `<small>${esc(current.names.join(", "))}</small>` : ""}
      <div class="tabs">${tabs.map((s,i) => `<button data-tab="${i}" aria-pressed="${i === tab}">${s}</button>`).join("")}</div>
      <div class="content">${[findings,build,review,updates][tab]()}</div>
    </div>`;
  refresh();
  if (focus) workspace.querySelector(focus)?.focus({preventScroll:true});
}

function save(name, text, type = "text/plain") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], {type:type + ";charset=utf-8"}));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
function comparisonLine() {
  const f = current.fields;
  return [match[state()], "Git " + (f.candidate || "—"), "CI " + (f.built || "—"),
    t("산출물 ","Artifact ") + (f.artifact || "—"), t("스토어 ","Store ") + (f.store || "—")].join(" · ");
}
function reportText() {
  return [current.sample ? sampleLabel : stamp(current.checkedAt), current.fields.client, current.title,
    ...current.names.filter(name => name !== current.title), platform(current), labels[status(current)],
    ...current.findings.map(f => f.severity + " · " + f.code + " · " + f.title),
    ...current.unresolved, comparisonLine(), ...current.logs,
    t("로컬 검토 기록입니다. 실제 승인·배포 상태는 스토어에서 확인하세요.","Local notes. Verify approval and release in the store.")].join("\r\n");
}

workspace.addEventListener("input", ({target}) => {
  if (!target.name) return;
  current.fields[target.name] = target.type === "checkbox" ? target.checked : target.value.trim();
  if (["candidate","built","artifact","store","issue","fixId","version","change"].includes(target.name)) {
    current.fields.live = false;
    const check = workspace.querySelector("[name=live]");
    if (check) check.checked = false;
  }
  $("notice").textContent = "";
  refresh();
});
workspace.addEventListener("click", event => {
  const el = event.target.closest("button");
  if (!el) return;
  const {list, app, tab:next} = el.dataset;
  const f = current.fields;
  if (list !== undefined) {
    if (list === "1" && !imports.length) return dialog.showModal();
    apps = list === "0" ? samples : imports;
    current = apps[0];
    render(`[data-list="${list}"]`);
  } else if (app !== undefined) {
    current = apps[Number(app)];
    render(`[data-app="${app}"]`);
  } else if (next !== undefined) {
    tab = Number(next);
    render(`[data-tab="${tab}"]`);
  } else if (el.id === "record") {
    if (!f.note || !f.reviewer) {
      $("notice").textContent = t("검토자와 메모를 입력하세요.","Enter a reviewer and a note.");
      return;
    }
    current.logs.push([new Date().toISOString(), f.client, f.reviewer, f.decision || t("검토 중","Pending"),
      f.note, comparisonLine()].filter(Boolean).join(" · "));
    f.note = "";
    render("#record");
  } else if (el.id === "export") save("mimi-report.txt", reportText());
  else if (el.id === "save") save("mimi-drafts.txt", $("draft").value);
  else if (el.id === "calendar") {
    if (!f.date) return workspace.querySelector("[name=date]").focus();
    save("mimi-check.ics", calendar(f.date, crypto.randomUUID(), new Date()), "text/calendar");
  } else if (el.id === "remove" && apps === imports &&
      confirm(t("이 결과와 검토 기록을 지울까요?","Remove this report and its notes?"))) {
    imports.splice(imports.indexOf(current),1);
    if (!imports.length) apps = samples;
    current = apps[0];
    render("[data-app]");
  }
});

const dialog = document.createElement("dialog");
dialog.setAttribute("aria-labelledby","import-title");
dialog.innerHTML = `<form method="dialog"><button aria-label="${t("닫기","Close")}">×</button></form>
  <h3 id="import-title">${t("점검 결과 가져오기","Import reports")}</h3>
  <p>${t("앱 폴더에서 아래 명령으로 파일을 만드세요. 같은 이름의 파일은 덮어씁니다.","Run this in your app directory. It overwrites a file of the same name.")}</p>
  <code>npx mimi-seed check --local --json &gt; mimi-report.json</code>
  ${button("copy-json", t("명령어 복사","Copy command"))}
  <label for="reports">${t("JSON 파일 선택 · 총 12개까지, 파일당 5 MB","Select JSON files · 12 total, 5 MB per file")}</label>
  <input id="reports" type="file" multiple accept=".json,application/json">
  <p id="file-error" role="alert"></p>`;
$("desk").append(dialog);
$("import").hidden = false;
$("import").onclick = () => dialog.showModal();
const reportLink = document.createElement("a");
reportLink.className = "report-link";
reportLink.href = "#desk";
reportLink.textContent = t("JSON 저장 명령어 보기 · 결과 가져오기 →", "Get the JSON command and import reports →");
reportLink.onclick = () => dialog.showModal();
document.querySelector(".check-run").append(reportLink);
$("copy-json").onclick = async () => {
  const code = dialog.querySelector("code");
  try {
    await navigator.clipboard.writeText(code.textContent);
    $("copy-json").textContent = t("복사됨","Copied");
  } catch {
    window.getSelection().selectAllChildren(code);
    $("file-error").textContent = t("선택한 명령어를 복사하세요.","Copy the selected command.");
  }
};
$("reports").onchange = async event => {
  const files = [...event.target.files];
  if (!files.length) return;
  event.target.value = "";
  const error = $("file-error");
  error.textContent = "";
  if (imports.length + files.length > 12 || files.some(f => f.size > 5_000_000)) {
    error.textContent = t("총 12개, 파일당 5 MB까지 가능합니다.","Limit of 12 reports, 5 MB per file.");
    return;
  }
  const batch = [];
  event.target.disabled = true;
  try {
    for (const file of files) {
      const data = parseReport(await file.arrayBuffer(), ko);
      batch.push(entry(data, data.names.length === 1 ? data.names[0] : file.name));
    }
    if (!dialog.open) return;
    imports.push(...batch);
    apps = imports;
    current = batch[0];
    tab = 0;
    dialog.close();
    $("desk").scrollIntoView();
    render('[data-app][aria-pressed="true"]');
  } catch {
    error.textContent = files[batch.length]?.name + t(" · 올바른 Release Doctor JSON인지 확인하세요. 추가한 파일이 없습니다.",
      " · Expected Release Doctor JSON. No files added.");
  } finally {
    event.target.disabled = false;
  }
};
render();
