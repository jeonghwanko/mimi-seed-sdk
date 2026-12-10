import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const root = new URL("./public/", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8").replaceAll("\r\n", "\n");
const write = (path, content) => writeFileSync(new URL(path, root), content);
const base = "https://mimi-seed.oddbout.com";
const docs = "https://github.com/jeonghwanko/mimi-seed-sdk/blob/main/docs/user-guide/";
const escape = s => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const guides = JSON.parse(read("../../docs/growth/release-guides.json"));
const examples = {
  slug: "validation-examples",
  title: "Release Doctor validation examples",
  koTitle: "Release Doctor 검증 사례",
  intro: "See what Release Doctor detected in five public projects at the recorded commits.",
  koIntro: "공개 프로젝트 5개에서 Release Doctor가 어떤 설정을 감지했는지 커밋별로 확인하세요.",
};
const pages = [...guides, examples];
const path = (lang, g) => (lang === "en" ? "/en" : "") + "/guides/" + g.slug;
const languages = ["ko", "en"];
const alternates = (g, tag) => languages.map(lang =>
  `<${tag} rel="alternate" hreflang="${lang}" href="${base + path(lang, g)}"/>`).join("\n    ");

for (const lang of languages) {
  const ko = lang === "ko";
  const home = ko ? "/" : "/en/";
  const local = g => path(lang, g);
  const title = g => escape(ko ? g.koTitle : g.title);
  const file = home.slice(1) + "index.html";
  const html = read(file);
  const link = g => `<a href="${local(g)}">${title(g)}</a>`;
  const nav = current => `<section class="release-links" aria-labelledby="release-heading">
      <h2 id="release-heading">${ko ? "출시 전 점검" : "Pre-release checks"}</h2>
      <ul>${pages.filter(g => g !== current).map(g => `<li>${link(g)}</li>`).join("\n        ")}</ul>
    </section>`;
  const block = "<!-- release:links -->\n    " + nav() + "\n    <!-- /release:links -->";
  const marker = '    <p class="account-note">';
  if (!html.includes(marker)) throw Error("Missing homepage insertion point");
  write(file, html.includes("<!-- release:links -->")
    ? html.replace(/<!-- release:links -->[\s\S]*?<!-- \/release:links -->/, block)
    : html.replace(marker, "    " + block + "\n" + marker));

  const doc = name => docs + "release-doctor-" + name + (ko ? ".ko" : "") + ".md";
  const rows = read("../../docs/user-guide/release-doctor-validation" + (ko ? ".ko" : "") + ".md")
    .split("\n").filter(line => line.startsWith("| `")).slice(0, 5);
  if (rows.length !== 5) throw Error("Check validation baseline table");
  const results = rows.map(row => {
    const [, project, commit, , result] = row.split("|").map(cell => escape(cell.trim().replaceAll("`", "")));
    return `<li><strong>${project}</strong> <code>${commit}</code><p>${result}</p></li>`;
  }).join("\n");
  const check = html.match(/<section class="check"[\s\S]*?<\/section>/)[0];
  mkdirSync(new URL(home.slice(1) + "guides/", root), { recursive: true });
  for (const g of pages) {
    const url = base + local(g);
    const other = path(ko ? "en" : "ko", g);
    const intro = escape(ko ? g.koIntro : g.intro);
    const head = html.slice(0, html.indexOf("  <title>")) + `  <title>${title(g)} · Mimi Seed</title>
  <meta name="description" content="${intro}">
  <link rel="canonical" href="${url}">
  <meta property="og:title" content="${title(g)} · Mimi Seed">
  <meta property="og:description" content="${intro}">
  <meta property="og:url" content="${url}">
  ${alternates(g, "link")}
` + html.slice(html.indexOf('  <link rel="icon"'), html.indexOf('    <section class="hero"'))
      .replace('  <script src="/intro-video.js" defer></script>\n', "")
      .replace('href="#guides"', `href="${home}#guides"`)
      .replace(/class="lang" href="[^"]+"/, `class="lang" href="${other}"`);
    const footer = html.slice(html.indexOf("<!-- oddbout:footer -->"))
      .replace('data-href="/"', `data-href="${path("ko", g)}"`)
      .replace('data-href="/en/"', `data-href="${path("en", g)}"`);
    const detail = g === examples
      ? `<ul class="results">${results}</ul>
      <a href="${doc("validation")}">${ko ? "전체 검증 기록" : "Full validation report"}</a>`
      : `<p>${escape(ko ? g.koDetail : g.detail)}</p>
      <a href="${escape(g.source)}">${ko ? "공식 문서 보기" : "Official documentation"} ↗</a>`;
    write(local(g).slice(1) + ".html", head + `    <article class="release-article">
      <h1>${title(g)}</h1>
      <p class="intro">${intro}</p>
      ${detail}
    </article>
    ${check}
    <section class="release-next">
      <h2>${ko ? "점검 결과를 확인한 뒤" : "After your first check"}</h2>
      <p>${ko ? "보고서에서 근거 파일과 권장 조치를 확인하세요. 스토어 점검에는 <code>npx mimi-seed init</code>으로 계정을 연결하세요." : "Review the evidence and recommended actions in the report. Connect your store account with <code>npx mimi-seed init</code> for store checks."}</p>
      <a href="${doc("ci")}">${ko ? "CI에서 점검 자동화하기" : "Run checks in CI"}</a>
      <p class="account-note">${ko ? "로컬 점검은 스토어 승인을 보장하지 않습니다. 상업적 이용에는 별도 라이선스가 필요합니다." : "Local checks do not guarantee store approval. Commercial use requires a separate license."} <a href="/privacy/sdk-usage/">${ko ? "사용 통계 수집 안내" : "Optional usage measurement"}</a></p>
    </section>
    ${nav(g)}
  </main>
${footer}`);
  }
}

const entries = pages.flatMap(g => languages.map(lang => `  <url>
    <loc>${base + path(lang, g)}</loc>
    ${alternates(g, "xhtml:link")}
  </url>`));
const sitemap = read("sitemap.xml").replace(/  <!-- release:urls -->[\s\S]*?  <!-- \/release:urls -->\n/, "");
write("sitemap.xml", sitemap.replace("</urlset>", `  <!-- release:urls -->
${entries.join("\n")}
  <!-- /release:urls -->
</urlset>`));
