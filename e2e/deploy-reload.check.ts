import { WEB_BUILD_HEADER, WEB_BUILD_META } from "@alpacawork/contract/control";
import { expect, open, test } from "./fixtures.ts";

const previousBuild = "previous-browser-build";

for (const { title, staleNavigations, failedProbes, loadedBuild, expectedLoads, expectedProbes } of [
  { title: "a new build reloads the open task once", staleNavigations: 1, failedProbes: 0, loadedBuild: true, expectedLoads: 2, expectedProbes: 0 },
  { title: "a stale page retries once when the new build can be read", staleNavigations: 2, failedProbes: 0, loadedBuild: true, expectedLoads: 3, expectedProbes: 1 },
  { title: "a temporary HTML error recovers without another feed connection", staleNavigations: 2, failedProbes: 1, loadedBuild: true, expectedLoads: 3, expectedProbes: 2 },
  { title: "an unreadable build offers a manual reload", staleNavigations: Infinity, failedProbes: Infinity, loadedBuild: false, expectedLoads: 2, expectedProbes: 2 },
  { title: "a stale page that survives a retry offers a manual reload", staleNavigations: Infinity, failedProbes: 0, loadedBuild: false, expectedLoads: 3, expectedProbes: 1 },
]) {
  test(title, async ({ page, runtime }) => {
    // The package version stays the same. Change only what build the open feed and the next document report.
    let loads = 0;
    let probes = 0;
    await page.route(url => url.pathname === "/", async route => {
      if (!route.request().isNavigationRequest()) {
        probes++;
        if (probes <= failedProbes) return route.fulfill({ status: 503, body: "Test unavailable" });
        return route.continue();
      }
      loads++;
      if (loads > staleNavigations) return route.continue();
      const response = await route.fetch();
      const build = response.headers()[WEB_BUILD_HEADER.toLowerCase()]!;
      const body = (await response.text()).replace(`name="${WEB_BUILD_META}" content="${build}"`,
        `name="${WEB_BUILD_META}" content="${previousBuild}"`);
      await route.fulfill({ response, body });
    });
    await page.addInitScript(({ header, previous }) => {
      const fetchFromServer = window.fetch;
      window.fetch = async (...args) => {
        const response = await fetchFromServer(...args);
        if (String(args[0]) !== "/api/events" || !response.ok || sessionStorage.getItem("test:deployed")) return response;
        const headers = new Headers(response.headers);
        headers.set(header, previous);
        return new Response(response.body, { status: response.status, headers });
      };
    }, { header: WEB_BUILD_HEADER, previous: previousBuild });
    await open(page, runtime, "?agent=1&task=T111");
    const url = page.url();
    const served = await page.request.get(url);
    const newBuild = served.headers()[WEB_BUILD_HEADER.toLowerCase()]!;
    const marker = page.locator(`meta[name="${WEB_BUILD_META}"]`);
    await expect(marker).toHaveAttribute("content", previousBuild);
    expect(loads).toBe(1);

    const navigation = page.waitForEvent("framenavigated", frame => frame === page.mainFrame());
    await page.evaluate(() => {
      sessionStorage.setItem("test:deployed", "1");
      window.dispatchEvent(new Event("online"));
    });
    await navigation;
    await expect(page).toHaveURL(url);
    await expect(marker).toHaveAttribute("content", loadedBuild ? newBuild : previousBuild);
    if (!loadedBuild) await expect(page.getByRole("button", { name: "Reload", exact: true })).toBeVisible();
    else await expect(page.locator("[data-reader-task-id]")).toHaveText("T111");
    expect(loads).toBe(expectedLoads);
    expect(probes).toBe(expectedProbes);
  });
}
