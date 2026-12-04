(() => {
  if (window.top !== window || !['http:', 'https:'].includes(location.protocol)) return;

  document.addEventListener('click', event => {
    if (!event.isTrusted || event.defaultPrevented || event.button !== 0
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest('[data-markdown-body] a[href][target="_blank"]:not([download])');
    if (!(link instanceof HTMLAnchorElement)) return;
    if (!['http:', 'https:'].includes(link.protocol) || link.origin === location.origin) return;

    // Send the destination explicitly through the WebView's new-window event.
    // The native handler validates the URL again and denies the popup.
    event.preventDefault();
    window.open(link.href, '_blank', 'noopener,noreferrer');
  });
})();
