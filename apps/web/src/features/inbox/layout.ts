export function layoutFromUrl() {
  return new URLSearchParams(location.search).get("layout");
}
