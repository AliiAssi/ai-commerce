import { expect, test, type Page } from "@playwright/test";

import { onScreen } from "./support";

/**
 * Smart search, driven through the whole chain: browser → Next → web → ai → database.
 *
 * The stack script and CI both run the AI service with routing enabled, because retrieval
 * lives there — without it this suite would only ever exercise web's lexical fallback and
 * every assertion about chips below would silently pass by never rendering anything.
 *
 * These are §17's Frontend/E2E requirements: plain-GET forms, Arabic input direction, chips
 * that survive sort and pagination, conditional relevance, and no state dropped from links.
 */
const plates = (page: Page) => page.locator("article.plate");
const box = (page: Page) => page.getByTestId("header-search");
const panel = (page: Page) => page.getByTestId("search-panel");
const underlined = (page: Page) =>
  page.getByTestId("search-box").locator(".search-ghost .marked");
const chips = (page: Page) => onScreen(page.getByTestId("search-reading"));
const sort = (page: Page) => onScreen(page.getByLabel("Sort products"));

async function search(page: Page, query: string) {
  await page.goto(`/catalog?q=${encodeURIComponent(query)}`);
}

test.describe("search entry", () => {
  test("the header search is a plain GET form", async ({ page }) => {
    await page.goto("/");
    const form = page.locator('form[action="/catalog"]').first();

    await expect(form).toHaveAttribute("method", /get/i);
  });

  test("searching from the header lands on the catalog with the query in the URL", async ({
    page,
  }) => {
    await page.goto("/");
    const input = page.locator('form[action="/catalog"] input[name="q"]').first();
    await input.fill("olive oil");
    await input.press("Enter");

    await expect(page).toHaveURL(/\/catalog\?q=olive\+oil|\/catalog\?q=olive%20oil/);
    await expect(plates(page).first()).toBeVisible();
  });

  test("the search input renders either language in its own direction", async ({ page }) => {
    // §5.1: a fixed dir would render one of the two languages backwards.
    await page.goto("/catalog");

    await expect(box(page)).toHaveAttribute("dir", "auto");
  });

  test("the box arrives once and already filled, so no typing is ever swapped away", async ({
    request,
  }) => {
    const html = await (await request.get("/catalog?q=soap")).text();
    const boxes = html.match(/<input[^>]*data-testid="header-search"[^>]*>/g) ?? [];

    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toContain('value="soap"');
  });

  test("the shopper's original query stays in the box", async ({ page }) => {
    await search(page, "زيت زيتون");

    await expect(box(page)).toHaveValue("زيت زيتون");
  });
});

test.describe("while typing", () => {
  test("the words the search understands are underlined", async ({ page }) => {
    await page.goto("/");
    await box(page).fill("soap from Tripoli under $15");

    await expect(underlined(page)).toHaveText(["soap", "Tripoli", "under $15"]);
  });

  test("matching goods appear before anything is submitted", async ({ page }) => {
    await page.goto("/");
    await box(page).fill("soap from Tripoli");

    await expect(panel(page).getByRole("option").first()).toContainText("Soap");
    await expect(page).toHaveURL(/\/$/);
  });

  test("a condition switched off in the panel stays off in the results", async ({ page }) => {
    await page.goto("/");
    await box(page).fill("soap from Tripoli");

    const origin = panel(page).getByTestId("panel-chip-origin");
    await origin.click();
    await expect(origin).toHaveAttribute("aria-pressed", "false");
    await expect(underlined(page)).toHaveText(["soap"]);
    await box(page).press("Enter");

    await expect(page).toHaveURL(/ignore_inferred=origin/);
    await expect(page.getByTestId("chip-origin")).toHaveAttribute("data-on", "false");
    await expect(box(page)).toHaveValue("soap from Tripoli");
  });

  test("the arrow keys pick a product and Enter opens it", async ({ page }) => {
    await page.goto("/");
    await box(page).fill("soap from Tripoli");
    const first = panel(page).getByRole("option").first();
    await expect(first).toBeVisible();

    await box(page).press("ArrowDown");
    await expect(first).toHaveAttribute("aria-selected", "true");
    await box(page).press("Enter");

    await expect(page).toHaveURL(/\/products\/\d+$/);
    await expect(panel(page)).toHaveCount(0);
  });

  test("Escape closes the panel, then empties the box", async ({ page }) => {
    await page.goto("/");
    await box(page).fill("soap");
    await expect(panel(page)).toBeVisible();

    await box(page).press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(box(page)).toHaveValue("soap");

    await box(page).press("Escape");
    await expect(box(page)).toHaveValue("");
  });

  test("an empty box offers examples, and choosing one fills it", async ({ page }) => {
    await page.goto("/");
    await box(page).click();

    await panel(page)
      .getByRole("option", { name: /blown glass from the south/ })
      .click();

    await expect(box(page)).toHaveValue("blown glass from the south");
    await expect(panel(page).getByTestId("panel-chip-origin")).toBeVisible();
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test("the panel covers the page, the assistant button included", async ({ page }) => {
      await page.goto("/");
      const launcher = page.getByRole("button", { name: "Open the store assistant" });
      await expect(launcher).toBeVisible();
      const spot = await launcher.boundingBox();

      await box(page).click();
      await expect(panel(page)).toBeVisible();

      const onTop = await page.evaluate(
        ({ x, y }) =>
          document.elementFromPoint(x, y)?.closest("[data-testid=search-panel]") !== null,
        { x: spot!.x + spot!.width / 2, y: spot!.y + spot!.height / 2 },
      );
      expect(onTop).toBe(true);
    });
  });
});

test.describe("interpreted filters", () => {
  test("what the parser understood is shown as chips", async ({ page }) => {
    await search(page, "soap from Tripoli");

    await expect(chips(page)).toBeVisible();
    await expect(page.getByTestId("chip-origin")).toContainText("Tripoli");
  });

  test("a price phrase becomes a chip and narrows the results", async ({ page }) => {
    await search(page, "olive oil under $25");

    await expect(page.getByTestId("chip-max_price")).toContainText("Under $25");
  });

  test("removing a chip keeps the visible query unchanged", async ({ page }) => {
    // §5.2.1: the URL must never contradict the search box.
    await search(page, "housewarming gift from Bcharre under $30");
    await page.getByTestId("chip-origin").click();

    await expect(page).toHaveURL(/ignore_inferred=origin/);
    await expect(box(page)).toHaveValue("housewarming gift from Bcharre under $30");
  });

  test("a chip switched off stays in place and can be put back", async ({ page }) => {
    await search(page, "soap from Tripoli");
    const origin = page.getByTestId("chip-origin");

    await origin.click();
    await expect(origin).toHaveAttribute("data-on", "false");
    await origin.click();

    await expect(origin).toHaveAttribute("data-on", "true");
    await expect(page).not.toHaveURL(/ignore_inferred/);
  });

  test("the same words are underlined in the title", async ({ page }) => {
    await search(page, "soap from Tripoli under $15");

    await expect(page.getByTestId("search-title").locator(".marked")).toHaveText([
      "soap",
      "Tripoli",
      "under $15",
    ]);
  });

  test("removing a chip widens the results but keeps the others", async ({ page }) => {
    await search(page, "housewarming gift from Bcharre under $30");
    const narrow = await plates(page).count();

    await page.getByTestId("chip-max_price").click();

    await expect(page.getByTestId("chip-max_price")).toHaveAttribute("data-on", "false");
    await expect(page.getByTestId("chip-origin")).toHaveAttribute("data-on", "true");
    expect(await plates(page).count()).toBeGreaterThan(narrow);
  });

  test("a suppressed inference survives a sort change", async ({ page }) => {
    await search(page, "housewarming gift from Bcharre under $30");
    await page.getByTestId("chip-origin").click();
    await expect(page).toHaveURL(/ignore_inferred=origin/);

    await sort(page).selectOption("price_asc");

    await expect(page).toHaveURL(/ignore_inferred=origin/);
    await expect(page).toHaveURL(/sort=price_asc/);
    await expect(page).toHaveURL(/q=/);
  });

  /**
   * Picking a category is a browse gesture, so it ends the search rather than intersecting
   * with it. `ignore_inferred` goes with it: those names refer to inferences drawn from `q`,
   * so keeping them without `q` would leave suppressions with nothing left to suppress.
   */
  test("a category link clears the search term", async ({ page }) => {
    await search(page, "gift from Bcharre under $30");
    await page.getByTestId("chip-origin").click();
    // Wait for the chip's navigation to land, or the category link clicked below is still the
    // one the previous render drew — which carries no ignore_inferred and passes vacuously.
    await expect(page).toHaveURL(/ignore_inferred=origin/);

    await page
      .locator("aside")
      .getByRole("link", { name: /^Cedar/ })
      .click();

    await expect(page).toHaveURL(/category=woodwork/);
    await expect(page).not.toHaveURL(/[?&]q=/);
    await expect(page).not.toHaveURL(/ignore_inferred/);
    await expect(page).not.toHaveURL(/sort=relevance/);
  });

  test("explicit filters survive a category link even though the term does not", async ({
    page,
  }) => {
    await page.goto("/catalog?q=soap&max_price=30&in_stock_only=true");

    await page
      .locator("aside")
      .getByRole("link", { name: /^Cedar/ })
      .click();

    await expect(page).toHaveURL(/category=woodwork/);
    await expect(page).toHaveURL(/max_price=30/);
    await expect(page).toHaveURL(/in_stock_only=true/);
    await expect(page).not.toHaveURL(/[?&]q=/);
  });

  test("clearing the search keeps the filters the shopper chose", async ({ page }) => {
    await page.goto("/catalog?q=soap&max_price=30");

    await onScreen(page.getByTestId("clear-search")).click();

    await expect(page).not.toHaveURL(/[?&]q=/);
    await expect(page).toHaveURL(/max_price=30/);
  });

  test("a price the words asked for can be emptied in the rail", async ({ page }) => {
    await search(page, "olive oil under $25");
    const most = page.locator('aside input[name="max_price"]');
    await expect(most).toHaveValue("25");

    await most.fill("");
    await page.locator("aside").getByRole("button", { name: "Apply" }).click();

    await expect(page).toHaveURL(/ignore_inferred=max_price/);
    await expect(page.getByTestId("chip-max_price")).toHaveAttribute("data-on", "false");
    await expect(most).toHaveValue("");
  });

  test("words the store cannot match are said out loud", async ({ page }) => {
    await search(page, "blorptang under $40");

    await expect(page.getByTestId("unmatched-note")).toContainText("blorptang");
    await expect(plates(page).first()).toBeVisible();
  });
});

test.describe("relevance sorting", () => {
  test("relevance is offered only when a query is active", async ({ page }) => {
    await page.goto("/catalog");
    await expect(sort(page).locator("option")).not.toContainText(["Best match"]);

    await search(page, "olive oil");
    await expect(sort(page).locator('option[value="relevance"]')).toHaveCount(1);
  });

  test("relevance is the default with a query, and stays out of the URL", async ({ page }) => {
    await search(page, "olive oil");

    await expect(sort(page)).toHaveValue("relevance");
    expect(page.url()).not.toContain("sort=");
  });

  test("asking for the cheapest sorts by price", async ({ page }) => {
    await search(page, "cheapest soap");

    await expect(sort(page)).toHaveValue("price_asc");
    await expect(page.getByTestId("chip-sort")).toContainText("Lowest price first");
    const prices = await page
      .locator("article.plate .font-serif.tabular-nums")
      .evaluateAll((all) => all.map((price) => Number(price.textContent!.replace("$", ""))));
    expect(prices.length).toBeGreaterThan(1);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
  });

  test("browsing defaults to newest", async ({ page }) => {
    await page.goto("/catalog");

    await expect(sort(page)).toHaveValue("newest");
  });

  test("an explicit sort reorders the matched set rather than the whole catalog", async ({
    page,
  }) => {
    await search(page, "olive oil");
    const matched = await plates(page).count();

    await sort(page).selectOption("price_asc");

    await expect(page).toHaveURL(/sort=price_asc/);
    await expect(page).toHaveURL(/q=/);
    expect(await plates(page).count()).toBe(matched);
  });
});

test.describe("preserved state", () => {
  test("a query survives pagination", async ({ page }) => {
    await search(page, "lebanese");
    await expect(page.getByRole("link", { name: /Next/ })).toBeVisible();

    await page.getByRole("link", { name: /Next/ }).click();

    await expect(page).toHaveURL(/page=2/);
    await expect(page).toHaveURL(/q=lebanese/);
    await expect(plates(page).first()).toBeVisible();
  });

  test("an explicit price filter survives a search", async ({ page }) => {
    await page.goto("/catalog?q=olive&max_price=20");

    await expect(page.locator('aside input[name="max_price"]')).toHaveValue("20");
    await expect(page).toHaveURL(/q=olive/);
  });

  test("the sidebar form keeps the query when a price is applied", async ({ page }) => {
    await search(page, "olive oil");
    await page.locator('aside input[name="max_price"]').fill("20");
    await page.getByRole("button", { name: "Apply" }).click();

    await expect(page).toHaveURL(/max_price=20/);
    await expect(page).toHaveURL(/q=olive/);
  });
});

test.describe("bilingual behaviour", () => {
  test("an Arabic query resolves its filters and returns products", async ({ page }) => {
    // No Arabic text exists in the catalog, so the deterministic filters are the whole answer
    // until the embedding phases land — which is exactly what this proves still works.
    await search(page, "صابون من طرابلس");

    await expect(plates(page).first()).toBeVisible();
    await expect(page.getByTestId("chip-origin")).toBeVisible();
  });

  test("Arabic search feedback renders right-to-left", async ({ page }) => {
    await search(page, "صابون من طرابلس");

    await expect(chips(page)).toHaveAttribute("dir", "rtl");
  });

  test("an Arabic no-result search explains itself in Arabic", async ({ page }) => {
    await search(page, "زززلاشيء");

    await expect(page.getByText("لا شيء في المتجر يناسب «زززلاشيء».")).toBeVisible();
  });
});

test.describe("empty states", () => {
  test("no matches reads differently from filters being too narrow", async ({ page }) => {
    await search(page, "zzzznotathing");
    await expect(page.getByText("Nothing in the store fits “zzzznotathing”.")).toBeVisible();

    await page.goto("/catalog?q=olive+oil&max_price=1");
    await expect(page.getByText("Nothing in the store fits all of that.")).toBeVisible();
  });

  test("an empty state offers a way back to browsing", async ({ page }) => {
    await search(page, "zzzznotathing");

    await page.getByRole("link", { name: "Browse everything" }).click();

    await expect(page).toHaveURL(/\/catalog$/);
    await expect(plates(page).first()).toBeVisible();
  });

  test("the assistant is handed the search without it being sent", async ({ page }) => {
    await search(page, "zzzznotathing");

    await page.getByRole("button", { name: "Ask the assistant instead" }).click();

    const assistant = page.getByRole("dialog", { name: "Store assistant" });
    await expect(assistant.getByRole("textbox")).toHaveValue("zzzznotathing");
  });
});

test.describe("honesty", () => {
  test("no provider or internal detail is ever rendered", async ({ page }) => {
    // §12: customer-facing copy must not expose "Ollama", "pgvector", keys or exceptions.
    await search(page, "olive oil under $25");
    const body = ((await page.locator("body").textContent()) ?? "").toLowerCase();

    for (const leak of ["ollama", "pgvector", "traceback", "internal-key", "asyncpg"]) {
      expect(body).not.toContain(leak);
    }
  });

  test("no relevance score is shown on a product", async ({ page }) => {
    // §7.4 keeps scores off the public contract, and §4 rules out a score badge.
    await search(page, "olive oil");
    const body = ((await page.locator("body").textContent()) ?? "").toLowerCase();

    expect(body).not.toContain("rrf");
    expect(body).not.toContain("similarity");
  });
});
