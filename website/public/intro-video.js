// Click-to-load YouTube player: the page loads no YouTube code until a visitor presses play.
document.querySelectorAll('a[data-youtube]').forEach((link) => {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    const frame = document.createElement('iframe');
    frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(link.dataset.youtube)}?autoplay=1&rel=0`;
    frame.title = link.getAttribute('aria-label') || 'YouTube';
    frame.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    frame.allowFullscreen = true;
    link.replaceWith(frame);
    frame.focus();
  });
});
