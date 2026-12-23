// Forwards only display-safe fields from pi-subscription-usage's structured event
// to Pi's RPC extension_ui_request stream. It never reads credentials or performs queries.
const STATUS_KEY = "ligma-companion-usage";
const CHANNEL = "subscription-usage/status/v1";

function modelIdentity(model) {
  if (typeof model === "string") {
    const trimmed = model.trim();
    return trimmed.includes("/") ? trimmed : undefined;
  }
  if (!model || typeof model !== "object") return undefined;
  const provider = typeof model.provider === "string" ? model.provider.trim() : "";
  const id = typeof model.id === "string" ? model.id.trim() : "";
  return provider && id ? `${provider}/${id}` : undefined;
}

function sanitize(event, model, publishedAtMs) {
  if (!event || event.v !== 1 || event.status !== "ready") {
    return { v: 1, status: "unavailable" };
  }
  const windows = Array.isArray(event.windows)
    ? event.windows.slice(0, 32).flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const kind = typeof item.kind === "string" ? item.kind : "";
        const label = typeof item.label === "string" ? item.label : kind;
        const remaining = Number(item.remainingPercent);
        const used = Number(item.usedPercent);
        if (!kind || !Number.isFinite(remaining) || !Number.isFinite(used)) return [];
        const out = { kind, label, remainingPercent: remaining, usedPercent: used };
        for (const key of ["windowMinutes", "resetsAt"]) {
          const value = Number(item[key]);
          if (item[key] !== undefined && Number.isFinite(value)) out[key] = value;
        }
        if (typeof item.resetCountdown === "string") out.resetCountdown = item.resetCountdown;
        return [out];
      })
    : [];
  if (windows.length === 0) {
    return { v: 1, status: "unavailable" };
  }
  const out = {
    v: 1,
    status: "ready",
    providerId: typeof event.providerId === "string" ? event.providerId : undefined,
    capturedAt: Number.isFinite(Number(event.capturedAt)) ? Number(event.capturedAt) : publishedAtMs,
    publishedAtMs,
    windows,
  };
  const tagged = modelIdentity(model);
  if (tagged) out.model = tagged;
  return out;
}

export default function ligmaPiUsageBridge(pi) {
  let ui;
  let pending;
  let ctx;
  let selectedModel;

  function actualModel() {
    return modelIdentity(ctx?.model) ?? modelIdentity(selectedModel);
  }

  function forward(payload) {
    pending = payload;
    if (!ui) return;
    try {
      ui.setStatus(STATUS_KEY, JSON.stringify(payload));
    } catch {
      // The RPC client may be shutting down; the next session_start republishes.
      ui = undefined;
    }
  }

  pi.events.on(CHANNEL, (event) => {
    forward(sanitize(event, actualModel(), Date.now()));
  });

  pi.on("session_start", (_event, nextCtx) => {
    ctx = nextCtx;
    selectedModel = nextCtx?.model ?? selectedModel;
    ui = nextCtx?.ui;
    if (pending) {
      if (pending.status === "ready" && !pending.model) {
        const tagged = actualModel();
        if (tagged) pending = { ...pending, model: tagged };
      }
      try {
        ui.setStatus(STATUS_KEY, JSON.stringify(pending));
      } catch {
        // Ignore a status update during startup; the extension will emit again.
      }
    }
  });

  pi.on("model_select", (event, nextCtx) => {
    ctx = nextCtx ?? ctx;
    selectedModel = event?.model ?? nextCtx?.model ?? selectedModel;
  });

  pi.on("session_shutdown", () => {
    ui = undefined;
    ctx = undefined;
    selectedModel = undefined;
  });
}
