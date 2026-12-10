// Only homepages and guides move hosts. Policy URLs stay on both domains.
export default {
  fetch(request, env) {
    const url = new URL(request.url);
    const moved = url.pathname === "/" || url.pathname === "/en/" || /^\/(en\/)?guides\//.test(url.pathname);
    if (url.hostname === "mimi-seed.pryzm.gg" && moved
        && ["GET", "HEAD"].includes(request.method)) {
      url.hostname = "mimi-seed.oddbout.com";
      return Response.redirect(url.href, 301);
    }
    return env.ASSETS.fetch(request);
  },
};
