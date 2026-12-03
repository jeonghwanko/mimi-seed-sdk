# Mimi Seed project site

The Korean homepage and its [English edition](https://mimi-seed.oddbout.com/en/) are static HTML. Edit the pages and shared assets in `public/`.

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
