// Pages serves both hostnames. Limit this Worker to guide requests via _routes.json.
export default {
  fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === "mimi-seed.pryzm.gg" && /^\/(en\/)?guides\//.test(url.pathname)
        && ["GET", "HEAD"].includes(request.method)) {
      url.hostname = "mimi-seed.oddbout.com";
      return Response.redirect(url.href, 301);
    }
    return env.ASSETS.fetch(request);
  },
};
