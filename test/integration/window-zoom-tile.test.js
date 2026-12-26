const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { Disposable, Emitter } = require("lumine");

describe("window-zoom tile", () => {
  let WindowZoomTile;
  let emitter;
  let presentation;
  let resolveInitialState;
  let tile;
  let baseline;
  let hideWhenDefault;
  let unsubscribe;

  beforeEach((t) => {
    // A package lifecycle spec may have unloaded the previous module generation.
    WindowZoomTile = require("../../lib/window-zoom-tile");
    baseline = lumine.config.get("core.zoomFactor");
    hideWhenDefault = lumine.config.get("window-zoom.hideWhenDefault");
    lumine.config.set("core.zoomFactor", 1);
    lumine.config.set("window-zoom.hideWhenDefault", true);
    emitter = new Emitter();
    unsubscribe = t.mock.fn();
    presentation = {
      getZoomState: () =>
        new Promise((resolve) => {
          resolveInitialState = resolve;
        }),
      onDidChangeZoomState: (callback) => {
        const subscription = emitter.on("zoom-state", callback);
        return new Disposable(() => {
          unsubscribe();
          subscription.dispose();
        });
      },
    };
    tile = new WindowZoomTile({ document, window: presentation });
  });

  afterEach(() => {
    tile.dispose();
    emitter.dispose();
    lumine.config.set("core.zoomFactor", baseline);
    if (hideWhenDefault === undefined) lumine.config.unset("window-zoom.hideWhenDefault");
    else lumine.config.set("window-zoom.hideWhenDefault", hideWhenDefault);
  });

  it("keeps a newer event when the initial native query resolves late", async () => {
    emitter.emit("zoom-state", { factor: 1.3, defaultFactor: 1 });
    assert.equal(tile.label.textContent, "130%");

    resolveInitialState({ factor: 1.1, defaultFactor: 1 });
    await tile.ready;

    assert.equal(tile.label.textContent, "130%");
    assert.equal(tile.element.hidden, false);
    assert.ok(tile.element.getAttribute("aria-label").includes("130%"));
  });

  it("disposes subscriptions and ignores initial reads and events after teardown", async (t) => {
    const before = tile.element.outerHTML;
    const [tooltip] = lumine.tooltips.findTooltips(tile.element);
    assert.notEqual(tooltip, undefined);

    tile.dispose();
    tile.dispose();
    emitter.emit("zoom-state", { factor: 1.3, defaultFactor: 1 });
    resolveInitialState({ factor: 1.1, defaultFactor: 1 });
    await tile.ready;

    assert.equal(unsubscribe.mock.callCount(), 1);
    assert.equal(tile.element.outerHTML, before);
    assert.ok(lumine.tooltips.findTooltips(tile.element).length === 0);
    const dispatch = t.mock.method(lumine.commands, "dispatch", () => {});
    tile.element.click();
    tile.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    assert.equal(dispatch.mock.callCount(), 0);
  });

  it("hides floating point noise around the configured factor", async () => {
    resolveInitialState({ factor: 1.2000000000000002, defaultFactor: 1.2 });
    await tile.ready;
    assert.equal(tile.element.hidden, true);

    emitter.emit("zoom-state", { factor: 1.25, defaultFactor: 1.2 });
    assert.equal(tile.element.hidden, false);
    assert.equal(tile.label.textContent, "125%");
    assert.ok(tile.description().includes("default 120%"));

    emitter.emit("zoom-state", { factor: 1.25, defaultFactor: 1.25 });
    assert.equal(tile.element.hidden, true);
  });

  it("stays hidden while the configured default is waiting for the matching native zoom", async () => {
    resolveInitialState({ factor: 1, defaultFactor: 1 });
    await tile.ready;
    assert.equal(tile.element.hidden, true);
    const before = tile.element.outerHTML;

    lumine.config.set("core.zoomFactor", 1.2);

    assert.equal(tile.element.hidden, true);
    assert.equal(tile.element.outerHTML, before);
    assert.ok(tile.description().includes("Window zoom: 100% (default 100%)"));

    emitter.emit("zoom-state", { factor: 1.2, defaultFactor: 1.2 });

    assert.equal(tile.element.hidden, true);
    assert.equal(tile.label.textContent, "120%");
    assert.ok(tile.element.getAttribute("aria-label").includes("120% (default 120%)"));
  });

  it("hides when the applied default catches up without changing the native factor", async () => {
    resolveInitialState({ factor: 1.2, defaultFactor: 1 });
    await tile.ready;
    assert.equal(tile.element.hidden, false);
    assert.equal(tile.label.textContent, "120%");

    lumine.config.set("core.zoomFactor", 1.2);
    assert.equal(tile.element.hidden, false);
    assert.ok(tile.description().includes("default 100%"));
    emitter.emit("zoom-state", { factor: 1.2, defaultFactor: 1.2 });

    assert.equal(tile.element.hidden, true);
    assert.equal(tile.label.textContent, "120%");
    assert.ok(tile.description().includes("default 120%"));
  });

  it("updates a permanently visible percentage only after the native state is applied", async () => {
    lumine.config.set("window-zoom.hideWhenDefault", false);
    resolveInitialState({ factor: 1, defaultFactor: 1 });
    await tile.ready;
    assert.equal(tile.element.hidden, false);
    const before = tile.element.outerHTML;

    lumine.config.set("core.zoomFactor", 1.2);
    assert.equal(tile.element.hidden, false);
    assert.equal(tile.element.outerHTML, before);
    assert.ok(tile.description().includes("100% (default 100%)"));

    emitter.emit("zoom-state", { factor: 1.2, defaultFactor: 1.2 });

    assert.equal(tile.element.hidden, false);
    assert.equal(tile.label.textContent, "120%");
    const [tooltip] = lumine.tooltips.findTooltips(tile.element);
    assert.ok(tooltip.getTitle().includes("120% (default 120%)"));
    lumine.config.set("window-zoom.hideWhenDefault", true);
    assert.equal(tile.element.hidden, true);
  });

  it("formats the native range and fractional percentages accurately", async () => {
    resolveInitialState({ factor: 0.25, defaultFactor: 1 });
    await tile.ready;
    assert.equal(tile.label.textContent, "25%");

    emitter.emit("zoom-state", { factor: 5, defaultFactor: 1 });
    assert.equal(tile.label.textContent, "500%");
    emitter.emit("zoom-state", { factor: 1.2345, defaultFactor: 1 });
    assert.equal(
      tile.label.textContent,
      `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(123.45)}%`,
    );
  });

  it("resets with Enter or Space and leaves other keys and right clicks alone", async (t) => {
    resolveInitialState({ factor: 1.05, defaultFactor: 1 });
    await tile.ready;
    const dispatch = t.mock.method(lumine.commands, "dispatch", () => {});

    tile.element.dispatchEvent(new MouseEvent("click", { button: 2, bubbles: true }));
    tile.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(dispatch.mock.callCount(), 0);

    for (const key of ["Enter", " "]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      tile.element.dispatchEvent(event);
      assert.equal(event.defaultPrevented, true);
    }
    assert.equal(dispatch.mock.callCount(), 2);
    assert.deepEqual(
      dispatch.mock.calls.map((call) => call.arguments),
      [
        [tile.element, "window:reset-zoom"],
        [tile.element, "window:reset-zoom"],
      ],
    );
  });

  it("leaves the existing focus intact when pressed", async () => {
    resolveInitialState({ factor: 1.05, defaultFactor: 1 });
    await tile.ready;
    const event = new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true });
    tile.element.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true);
  });
});
