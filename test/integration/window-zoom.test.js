const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

function assertZoom(actual, expected) {
  // Match eight decimal places, rounded to the nearest billionth.
  assert.ok(
    Number.isFinite(actual) && Math.round(Math.abs(expected - actual) * 1e9) <= 5,
    "Expected zoom " + expected + ", got " + actual,
  );
}
const path = require("path");

const packageRoot = path.resolve(__dirname, "../..");
const zoomCommands = ["window:zoom-in", "window:zoom-out", "window:reset-zoom"];
const setDefaultCommand = "window-zoom:set-as-default";
const menuCommands = [...zoomCommands, setDefaultCommand];

describe("window-zoom package", () => {
  let main;
  let baseline;
  let hideWhenDefault;

  const tileFor = (presentation) => presentation.getElement().querySelector(".window-zoom");
  const percentageFor = (presentation) =>
    tileFor(presentation)?.querySelector(".window-zoom-percentage").textContent;

  beforeEach(async () => {
    main = lumine.workspace.getMainWindow();
    baseline = lumine.config.get("core.zoomFactor");
    hideWhenDefault = lumine.config.get("window-zoom.hideWhenDefault");
    lumine.config.set("core.zoomFactor", 1);
    lumine.config.set("window-zoom.hideWhenDefault", true);
    globalThis.attachToDOM(main.getElement());
    await main.resetZoom();
    await lumine.packages.activatePackage("status-bar");
    await lumine.packages.activatePackage(packageRoot);
    await conditionPromise(() => percentageFor(main) === "100%", "the initial window zoom");
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("window-zoom");
    await lumine.workspace.discardEditorWindows();
    await main.resetZoom();
    lumine.config.set("core.zoomFactor", baseline);
    if (hideWhenDefault === undefined) lumine.config.unset("window-zoom.hideWhenDefault");
    else lumine.config.set("window-zoom.hideWhenDefault", hideWhenDefault);
    await lumine.packages.deactivatePackage("status-bar");
  });

  it("hides the default and shows the percentage after a native window zoom", async () => {
    const tile = tileFor(main);
    assert.equal(tile.tagName.toLowerCase(), "status-bar-tile");
    assert.equal(tile.hidden, true);

    await lumine.commands.dispatch(main.getElement(), "window:zoom-in");
    await conditionPromise(() => percentageFor(main) === "105%", "the changed zoom percentage");

    assert.equal(tile.hidden, false);
    assert.equal(tile.getAttribute("role"), "button");
    assert.equal(tile.tabIndex, 0);
    const [tooltip] = lumine.tooltips.findTooltips(tile);
    assert.ok(tooltip.getTitle().includes("105%"));
    assert.ok(tooltip.getTitle().includes("default 100%"));
    assert.ok(tooltip.getTitle().includes("Click to restore"));
    assert.ok(tile.getAttribute("aria-label").includes("105%"));

    await main.resetZoom();
    await conditionPromise(() => tile.hidden, "the tile to hide after reset");
    assert.equal(percentageFor(main), "100%");
  });

  it("keeps the applied native default coherent until a renderer setting is applied", async () => {
    const before = tileFor(main).outerHTML;
    lumine.config.set("core.zoomFactor", 1.2);

    // Spec windows do not apply user defaults, so no new native state is acknowledged.
    assert.deepEqual(await main.getZoomState(), { factor: 1, defaultFactor: 1 });
    assert.equal(tileFor(main).hidden, true);
    assert.equal(tileFor(main).outerHTML, before);
    assert.ok(tileFor(main).getAttribute("aria-label").includes("default 100%"));
  });

  it("updates every window when hiding at the default is toggled without hiding a changed zoom", async () => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    await conditionPromise(() => percentageFor(extra) === "100%", "the second default zoom");
    assert.equal(tileFor(main).hidden, true);
    assert.equal(tileFor(extra).hidden, true);

    lumine.config.set("window-zoom.hideWhenDefault", false);
    for (const presentation of [main, extra]) {
      assert.equal(tileFor(presentation).hidden, false);
      assert.equal(percentageFor(presentation), "100%");
    }
    await lumine.commands.dispatch(main.getElement(), "window:reset-zoom");
    assertZoom(await main.getZoomFactor(), 1);
    assert.equal(tileFor(main).hidden, false);

    await extra.zoomIn();
    await conditionPromise(() => percentageFor(extra) === "105%", "the changed second window");
    for (const hiddenAtDefault of [true, false, true]) {
      lumine.config.set("window-zoom.hideWhenDefault", hiddenAtDefault);
      assert.equal(tileFor(main).hidden, hiddenAtDefault);
      assert.equal(tileFor(extra).hidden, false);
      assert.equal(percentageFor(extra), "105%");
    }
  });

  it("returns keyboard focus to the local editor when reset hides the tile", async () => {
    const editor = await lumine.workspace.open();
    await main.zoomIn();
    await conditionPromise(() => percentageFor(main) === "105%", "the zoomed tile");
    const tile = tileFor(main);
    tile.focus();
    assert.equal(document.activeElement, tile);

    tile.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await conditionPromise(() => tile.hidden, "the tile to hide after keyboard reset");

    assert.equal(editor.getElement().contains(document.activeElement), true);
  });

  it("keeps window percentages independent and resets only the clicked tile's window", async () => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    await conditionPromise(() => percentageFor(extra) === "100%", "the second window tile");
    assert.notEqual(tileFor(extra), tileFor(main));
    assert.equal(tileFor(extra).ownerDocument, extra.getDocument());
    assert.equal(tileFor(extra).hidden, true);

    await main.zoomOut();
    await extra.zoomIn();
    await conditionPromise(
      () => percentageFor(main) === "95%" && percentageFor(extra) === "105%",
      "each window's native zoom notification",
    );

    main.getElement().focus();
    tileFor(extra).click();
    await conditionPromise(() => tileFor(extra).hidden, "the clicked window to reset");
    assertZoom(await extra.getZoomFactor(), 1);
    assertZoom(await main.getZoomFactor(), 0.95);
    assert.equal(percentageFor(main), "95%");
    assert.equal(tileFor(main).hidden, false);
  });

  it("runs each context-menu action in its original window despite another saved focus", async () => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    await extra.zoomIn();
    await main.zoomOut();
    await conditionPromise(() => percentageFor(extra) === "105%", "the second window zoom");
    const tile = tileFor(extra);
    assert.equal(tile.hasAttribute("data-context-menu-boundary"), true);

    for (const [command, expected] of [
      ["window:zoom-in", "110%"],
      ["window:zoom-out", "105%"],
      ["window:reset-zoom", "100%"],
    ]) {
      const menu = lumine.contextMenu.templateForEvent(
        { target: tile },
        { focusTarget: main.getElement() },
      );
      assert.deepEqual(
        menu.filter((item) => item.command).map((item) => item.command),
        menuCommands,
      );
      const popup = lumine.contextMenu.show(tile, menu, { focusTarget: main.getElement() });
      try {
        const item = menu.find((entry) => entry.command === command);
        const row = [...popup.element.querySelectorAll(".menu-item")].find(
          (element) => element.querySelector(".menu-item-name").textContent === item.label,
        );
        assert.notEqual(row.getAttribute("aria-disabled"), "true");
        row.click();
        await conditionPromise(() => percentageFor(extra) === expected, "the menu's zoom action");
      } finally {
        popup.close();
      }
      assertZoom(await main.getZoomFactor(), 0.95);
    }
    assert.equal(tile.hidden, true);
  });

  it("saves the context-menu window's zoom as the default instead of the other focused window", async () => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    await main.zoomOut();
    await extra.zoomIn();
    await extra.zoomIn();
    await conditionPromise(
      () => percentageFor(main) === "95%" && percentageFor(extra) === "110%",
      "the distinct window percentages",
    );
    const tile = tileFor(extra);
    assert.equal(lumine.commands.canDispatch(extra.getElement(), setDefaultCommand), true);
    const menu = lumine.contextMenu.templateForEvent(
      { target: tile },
      { focusTarget: main.getElement() },
    );
    assert.deepEqual(
      menu.filter((item) => item.command).map((item) => item.command),
      menuCommands,
    );
    const defaultIndex = menu.findIndex((item) => item.command === setDefaultCommand);
    assert.equal(menu[defaultIndex].label, "Set as Default");
    assert.equal(menu[defaultIndex - 1].type, "separator");

    const popup = lumine.contextMenu.show(tile, menu, { focusTarget: main.getElement() });
    try {
      const row = [...popup.element.querySelectorAll(".menu-item")].find(
        (element) => element.querySelector(".menu-item-name").textContent === "Set as Default",
      );
      assert.notEqual(row.getAttribute("aria-disabled"), "true");
      row.click();
      await conditionPromise(
        () => Math.abs(lumine.config.get("core.zoomFactor") - 1.1) < 1e-9,
        "the menu window's zoom to become the configured default",
      );
    } finally {
      popup.close();
    }

    assertZoom(await extra.getZoomFactor(), 1.1);
    // Spec windows keep their applied zoom/default pair until a native acknowledgement.
    assertZoom(await main.getZoomFactor(), 0.95);
    assert.equal(tileFor(main).hidden, false);
    assert.ok(tileFor(main).getAttribute("aria-label").includes("default 100%"));
  });

  it("retains the command's original window while its native zoom query is pending", async (t) => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    await extra.zoomIn();
    await extra.zoomIn();
    await main.zoomOut();
    await conditionPromise(() => percentageFor(extra) === "110%", "the command window tile");
    let resolveFactor;
    const factor = new Promise((resolve) => {
      resolveFactor = resolve;
    });
    const read = t.mock.method(extra, "getZoomFactor", () => factor);

    const command = lumine.commands.dispatch(tileFor(extra), setDefaultCommand);
    assert.ok(read.mock.callCount() > 0);
    main.getElement().focus();
    resolveFactor(1.1);
    await command;

    assertZoom(lumine.config.get("core.zoomFactor"), 1.1);
    assertZoom(await main.getZoomFactor(), 0.95);
  });

  it("keeps the percentage visible after Set as Default when hiding is disabled", async () => {
    lumine.config.set("window-zoom.hideWhenDefault", false);
    await main.zoomIn();
    await conditionPromise(() => percentageFor(main) === "105%", "the changed window zoom");

    await lumine.commands.dispatch(tileFor(main), setDefaultCommand);

    assertZoom(lumine.config.get("core.zoomFactor"), 1.05);
    assert.equal(tileFor(main).hidden, false);
    assert.equal(percentageFor(main), "105%");
    assert.ok(tileFor(main).getAttribute("aria-label").includes("default 100%"));
    const [tooltip] = lumine.tooltips.findTooltips(tileFor(main));
    assert.ok(tooltip.getTitle().includes("default 100%"));

    lumine.config.set("window-zoom.hideWhenDefault", true);
    assert.equal(tileFor(main).hidden, false);
  });

  it("retires provider-owned tiles and restores one instance per window after reactivation", async (t) => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    await main.zoomIn();
    await extra.zoomOut();
    await conditionPromise(() => percentageFor(extra) === "95%", "the second window tile");
    const retired = [tileFor(main), tileFor(extra)];

    await lumine.packages.deactivatePackage("status-bar");
    for (const tile of retired) {
      assert.equal(tile.isConnected, false);
      assert.equal(lumine.tooltips.findTooltips(tile).length, 0);
    }
    const dispatch = t.mock.method(lumine.commands, "dispatch");
    retired[0].click();
    retired[1].click();
    assert.equal(dispatch.mock.callCount(), 0);
    const retiredMarkup = retired.map((tile) => tile.outerHTML);
    lumine.config.set("window-zoom.hideWhenDefault", false);
    assert.deepEqual(
      retired.map((tile) => tile.outerHTML),
      retiredMarkup,
    );

    await lumine.packages.activatePackage("status-bar");
    await conditionPromise(
      () => percentageFor(main) === "105%" && percentageFor(extra) === "95%",
      "the replacement status bar's window tiles",
    );
    for (const presentation of [main, extra]) {
      assert.equal(presentation.getElement().querySelectorAll(".window-zoom").length, 1);
      assert.equal(lumine.tooltips.findTooltips(tileFor(presentation)).length, 1);
    }
    assert.notEqual(tileFor(main), retired[0]);
    assert.notEqual(tileFor(extra), retired[1]);
    await main.resetZoom();
    await conditionPromise(() => percentageFor(main) === "100%", "the restored default zoom");
    assert.equal(tileFor(main).hidden, false);
    lumine.config.set("window-zoom.hideWhenDefault", true);
    assert.equal(tileFor(main).hidden, true);
    assert.equal(tileFor(extra).hidden, false);
    assert.deepEqual(
      retired.map((tile) => tile.outerHTML),
      retiredMarkup,
    );
  });

  it("removes click handlers, tooltips and menu contributions when unloaded", async (t) => {
    await main.zoomIn();
    await conditionPromise(() => percentageFor(main) === "105%", "the zoomed tile");
    const retired = tileFor(main);
    assert.equal(lumine.commands.canDispatch(main.getElement(), setDefaultCommand), true);

    await lumine.packages.unloadPackage("window-zoom", { serialize: false });
    assert.equal(tileFor(main), null);
    assert.equal(lumine.tooltips.findTooltips(retired).length, 0);
    const dispatch = t.mock.method(lumine.commands, "dispatch");
    retired.click();
    assert.equal(dispatch.mock.callCount(), 0);
    assert.ok(
      !lumine.contextMenu
        .templateForElement(retired)
        .map((item) => item.command)
        .includes("window:reset-zoom"),
    );
    assert.equal(lumine.commands.canDispatch(main.getElement(), setDefaultCommand), false);
    for (const command of zoomCommands) {
      assert.equal(lumine.commands.canDispatch(main.getElement(), command), true);
    }

    const pack = await lumine.packages.activatePackage(packageRoot);
    await conditionPromise(() => percentageFor(main) === "105%", "the new package generation");
    assert.equal(main.getElement().querySelectorAll(".window-zoom").length, 1);
    assert.notEqual(tileFor(main), retired);
    assert.equal(lumine.tooltips.findTooltips(tileFor(main)).length, 1);
    assert.equal(lumine.commands.canDispatch(main.getElement(), setDefaultCommand), true);
    assert.equal(pack.mainModule.provideBackgroundTips().packageName, pack.metadata.name);
  });
});
