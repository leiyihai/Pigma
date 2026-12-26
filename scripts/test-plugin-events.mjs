import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginsRsPath = path.resolve(__dirname, "..", "src-tauri", "src", "plugins.rs");

function extractRunnerSource() {
  const rust = fs.readFileSync(pluginsRsPath, "utf8");
  const match = rust.match(/const RUNNER_JS: &str = r#"(?<runner>[\s\S]*?)"#;/);
  assert.ok(match?.groups?.runner, "Could not locate RUNNER_JS in src-tauri/src/plugins.rs");
  return match.groups.runner.replace("__FIND_HOST__", "() => null");
}

const runnerSource = extractRunnerSource();

function createHarness({ nativeEvents = false, initialPage = { id: "p1", selection: [{ id: "n1" }] } } = {}) {
  let nextTimerId = 1;
  const intervals = new Map();
  const timeouts = new Map();
  const nativeListeners = new Map();
  const offCalls = [];
  const errors = [];
  const notices = [];

  const api = {
    editorType: "figma",
    currentPage: initialPage,
    ui: {
      onmessage: null,
      close() {},
    },
    notify(message) {
      notices.push(String(message));
    },
    showUI() {},
    on(type, fn) {
      if (!nativeEvents) return;
      if (!nativeListeners.has(type)) nativeListeners.set(type, new Set());
      nativeListeners.get(type).add(fn);
    },
    once(type, fn) {
      if (!nativeEvents) return;
      const wrap = (...args) => {
        nativeListeners.get(type)?.delete(wrap);
        fn(...args);
      };
      this.on(type, wrap);
    },
    off(type, fn) {
      offCalls.push([type, fn]);
      nativeListeners.get(type)?.delete(fn);
    },
  };

  const sandbox = {
    window: null,
    console: {
      error(...args) {
        errors.push(args);
      },
    },
    setInterval(fn, ms) {
      const id = nextTimerId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    setTimeout(fn, ms = 0) {
      const id = nextTimerId++;
      timeouts.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timeouts.delete(id);
    },
  };
  sandbox.window = sandbox;
  sandbox.window.figma = api;

  const runner = vm.runInNewContext(`(${runnerSource})`, sandbox);

  const runPlugin = (mainFn) =>
    runner(
      {
        name: "Test Plugin",
        storage: "test-plugin",
        editorTypes: ["figma"],
        command: "",
        html: null,
        uiFiles: null,
      },
      mainFn,
    );

  const tickPoll = () => {
    for (const { fn, ms } of [...intervals.values()]) {
      if (ms < 1000) fn();
    }
  };

  const emitNative = (type) => {
    for (const fn of [...(nativeListeners.get(type) ?? [])]) fn();
  };

  const pollIntervalCount = () => [...intervals.values()].filter((t) => t.ms < 1000).length;

  return { api, sandbox, runPlugin, tickPoll, emitNative, pollIntervalCount, intervals, offCalls, errors, notices };
}

test("console API no-op: selectionchange fires once per change and stays quiet when unchanged", () => {
  const h = createHarness({ nativeEvents: false });
  let count = 0;
  let seen = [];

  const status = h.runPlugin((figma) => {
    figma.on("selectionchange", () => {
      count += 1;
      seen.push(figma.currentPage.selection.map((n) => n.id));
    });
  });
  assert.equal(status, "ok");
  assert.equal(h.pollIntervalCount(), 1);

  // Unchanged tick does not fire
  h.tickPoll();
  assert.equal(count, 0);

  // New selection fires once, repeated ticks do not re-fire
  h.api.currentPage.selection = [{ id: "n2" }, { id: "n3" }];
  h.tickPoll();
  h.tickPoll();
  h.tickPoll();
  assert.equal(count, 1);
  assert.deepEqual(seen, [["n2", "n3"]]);

  // Another change fires again
  h.api.currentPage.selection = [];
  h.tickPoll();
  assert.equal(count, 2);
  assert.deepEqual(seen[1], []);
});

test("console API no-op: currentpagechange fires on page switch without spurious selectionchange when selection stays empty", () => {
  const h = createHarness({ nativeEvents: false, initialPage: { id: "page-a", selection: [] } });
  let pageCount = 0;
  let selCount = 0;

  h.runPlugin((figma) => {
    figma.on("currentpagechange", () => {
      pageCount += 1;
    });
    figma.on("selectionchange", () => {
      selCount += 1;
    });
  });

  h.api.currentPage = { id: "page-b", selection: [] };
  h.tickPoll();
  h.tickPoll();
  assert.equal(pageCount, 1);
  assert.equal(selCount, 0);

  h.api.currentPage = { id: "page-c", selection: [{ id: "frame-1" }] };
  h.tickPoll();
  assert.equal(pageCount, 2);
  assert.equal(selCount, 1);
});

test("once fires once, off unsubscribes, and lazy polling starts/stops cleanly", () => {
  const h = createHarness({ nativeEvents: false });
  let onceCount = 0;
  let onCount = 0;
  let figmaRef;

  h.runPlugin((figma) => {
    figmaRef = figma;
    // No listeners yet -> no polling timer
    assert.equal(h.pollIntervalCount(), 0);
  });
  assert.equal(h.pollIntervalCount(), 0);

  const onSel = () => {
    onCount += 1;
  };
  figmaRef.once("selectionchange", () => {
    onceCount += 1;
  });
  figmaRef.on("selectionchange", onSel);
  assert.equal(h.pollIntervalCount(), 1);

  h.api.currentPage.selection = [{ id: "a" }];
  h.tickPoll();
  assert.equal(onceCount, 1);
  assert.equal(onCount, 1);

  h.api.currentPage.selection = [{ id: "b" }];
  h.tickPoll();
  assert.equal(onceCount, 1);
  assert.equal(onCount, 2);

  // Removing the last listener stops the polling interval immediately
  figmaRef.off("selectionchange", onSel);
  assert.equal(h.pollIntervalCount(), 0);

  h.api.currentPage.selection = [{ id: "c" }];
  h.tickPoll();
  assert.equal(onCount, 2);
});

test("closePlugin clears polling timer and unregisters native bridges", () => {
  const h = createHarness({ nativeEvents: true });
  let figmaRef;
  h.runPlugin((figma) => {
    figmaRef = figma;
    figma.on("selectionchange", () => {});
  });
  assert.equal(h.pollIntervalCount(), 1);

  figmaRef.closePlugin();
  assert.equal(h.pollIntervalCount(), 0);
  assert.equal(h.intervals.size, 0);
  assert.ok(h.offCalls.some(([type]) => type === "selectionchange"));
  assert.ok(h.offCalls.some(([type]) => type === "currentpagechange"));
});

test("native api.on dispatch triggers immediately and subsequent poll tick does not double-fire", () => {
  const h = createHarness({ nativeEvents: true });
  let selCount = 0;
  let pageCount = 0;

  h.runPlugin((figma) => {
    figma.on("selectionchange", () => {
      selCount += 1;
    });
    figma.on("currentpagechange", () => {
      pageCount += 1;
    });
  });

  h.api.currentPage.selection = [{ id: "native-1" }];
  h.emitNative("selectionchange");
  assert.equal(selCount, 1);

  // Follow-up poll sees the already-updated selection key and stays silent
  h.tickPoll();
  h.tickPoll();
  assert.equal(selCount, 1);

  h.api.currentPage = { id: "p2", selection: [{ id: "native-2" }] };
  h.emitNative("currentpagechange");
  assert.equal(pageCount, 1);
  assert.equal(selCount, 2);

  h.tickPoll();
  assert.equal(pageCount, 1);
  assert.equal(selCount, 2);
});

test("throwing listener is isolated and does not block sibling listeners", () => {
  const h = createHarness({ nativeEvents: false });
  let secondFired = 0;

  h.runPlugin((figma) => {
    figma.on("selectionchange", () => {
      throw new Error("boom");
    });
    figma.on("selectionchange", () => {
      secondFired += 1;
    });
  });

  h.api.currentPage.selection = [{ id: "x" }];
  h.tickPoll();
  assert.equal(secondFired, 1);
  assert.equal(h.errors.length, 1);
});
