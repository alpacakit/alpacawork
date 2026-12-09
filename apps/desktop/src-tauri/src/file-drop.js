// Keep WebKit and WebView2 from replacing the page with a dropped file or link.
// The composer still receives the original drop event and its files.
for (const type of ["dragenter", "dragover", "drop"]) {
  window.addEventListener(type, (event) => {
    const types = event.dataTransfer?.types;
    if (types?.includes("Files") || types?.includes("text/uri-list")) event.preventDefault();
  });
}
