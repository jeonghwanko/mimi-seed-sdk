# Mimi Seed project site

The Korean homepage and its [English edition](https://mimi-seed.oddbout.com/en/) are static HTML. Edit the pages and shared assets in `public/`.

The bilingual release desk on both homepages uses `public/desk.js` and `public/release-data.js`.
Run `node --test website/release-data.test.mjs` at the repository root. To exercise the complete flow,
select Orbit Notes, check both build values, then confirm availability on the Updates tab. For a real
noncommercial project, import the JSON output of Release Doctor from the project's directory.
Reports and notes stay in tab memory. The desk compares supplied values and exports local files.
It has no team authentication, remote notifications, publishing privileges or payment flow.

Run `node website/build-guides.mjs` from the repository root after refreshing the footer and before deploying. It rebuilds the Korean and English release pages, homepage links and sitemap entries from the homepages, `docs/growth/release-guides.json` and the validation baseline in `docs/user-guide/`. Commit the generated HTML and sitemap. Keep the extensionless guide paths stable for links from the previous domain.

The website uses the onion Mimi Seed mark, the same artwork as the repository's `icon.svg`. `public/mimi.svg` is a copy of it and serves as the favicon and the header logo next to the "Mimi Seed" wordmark text. Keep it in sync with `icon.svg`.

The hero shows the one-minute intro video in the page's language (YouTube `ghYQ3xeETak` on the Korean homepage, `Q0pFAnTo3Yg` on the English one) behind a click-to-load poster, `public/intro-poster.webp`. `public/intro-video.js` swaps in a `youtube-nocookie.com` player only when a visitor presses play; without JavaScript the poster links to the video on YouTube. To change the video, update the `data-youtube` id and link on both homepages and the poster.

The published HTML includes the ODDBOUT directory footer so its links work without JavaScript. Before publishing, regenerate it from the ODDBOUT web checkout with `node sync-footer.mjs /path/to/kaito_web` from this directory. The command refreshes the marked HTML and the matching stylesheet and language switcher in `public/directory/`. Both homepages link to each other through the language switcher. Policy pages keep their own language.

Preview from this directory with `python -m http.server 8080 --directory public`. To publish, use an authenticated Cloudflare Wrangler CLI from this directory:

```sh
wrangler pages deploy public --project-name mimi-seed-project-site --branch main
```

Cloudflare Pages serves [mimi-seed.oddbout.com](https://mimi-seed.oddbout.com/) from the production branch. The custom domain uses a CNAME to `mimi-seed-project-site.pages.dev`.

The privacy policy and terms have Korean pages at `/privacy/` and `/terms/` and English translations at `/en/privacy/` and `/en/terms/`. Change both languages together, and keep each page's footer language picker pointing at its counterpart.

`public/sitemap.xml` lists every page with its `hreflang` pair, and `public/robots.txt` points crawlers to it. When you add, move, or remove a page, update the sitemap in the same change. After publishing, resubmit `https://mimi-seed.oddbout.com/sitemap.xml` in Google Search Console.

## SDK usage collector

The Worker under `sdk-usage/` owns only `/api/sdk-usage`. It accepts opt-in events, limits requests per IP, and runs every day at 03:17 UTC (12:17 KST). D1 stores the latest aggregate and deletes event rows older than 90 days. The Worker uses the IP for rate limiting without persisting it in D1. No HTTP route exposes reports or stored events.

Use the Workers Free plan. The schedule performs aggregation in SQL to stay within the Worker CPU allowance. Cloudflare enforces daily request and database quotas on that plan. Keep the D1 resource ID in your local deploy config or supply it at deploy time. From `website/sdk-usage/`:

```sh
npx wrangler d1 migrations apply USAGE_DB --local
npx wrangler dev --test-scheduled
```

For production, create a D1 database named `mimi-seed-sdk-usage`, add its ID as `database_id` in a local copy of the Worker config in the same directory, and pass that copy with `--config` to the following commands. Publish the updated privacy pages with the Pages deploy command above.

```sh
npx wrangler d1 migrations apply USAGE_DB --remote
npx wrangler deploy
npx wrangler d1 execute USAGE_DB --remote --command "SELECT report FROM latest_report WHERE id = 1"
```

For active installations and return rates, run this read-only query from `website/sdk-usage/` with
the same private config. It reads the daily aggregate and returns no installation identifiers.

```sh
npx wrangler d1 execute USAGE_DB --remote --config <local-config> --file activity.sql
```

Deploy the updated Worker and privacy page before distributing clients. The existing database schema
is sufficient. The first scheduled run produces the new columns. A blank return percentage means the
cohort has no eligible installations or the row covers only one day. See [measurement definitions](../docs/growth/measurement.md).

To fulfill an installation deletion request, validate the supplied UUID and use a parameterized D1 query to delete `usage_event` rows matching `installation_id`. The report contains aggregate counts without installation identifiers.
