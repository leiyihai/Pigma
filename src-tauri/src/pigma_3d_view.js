(() => {
  // Modular camera view math, draft session and Figma UI3 panel builders for Pigma 3D
  const MAX_COORD = 1e12;
  const MIN_DISTANCE = 1e-5;
  const MIN_FOV = 1;
  const MAX_FOV = 179;
  const DEFAULT_RX = 12;
  const DEFAULT_RY = -28;
  const DEFAULT_FOV = 40;
  const DEG_TO_RAD = Math.PI / 180;
  const RAD_TO_DEG = 180 / Math.PI;

  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const cloneVec = (vec) => [Number(vec[0]), Number(vec[1]), Number(vec[2])];
  const cloneView = (view) => ({
    position: cloneVec(view.position),
    target: cloneVec(view.target),
    fov: Number(view.fov),
  });

  const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const scale3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross3 = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const len3 = (a) => Math.hypot(a[0], a[1], a[2]);
  const normalize3 = (a) => {
    const length = len3(a);
    if (!Number.isFinite(length) || length <= 0) return null;
    return [a[0] / length, a[1] / length, a[2] / length];
  };

  const computeBasis = (view) => {
    const forward = normalize3(sub3(view.target, view.position));
    if (!forward) return null;
    let worldUp = [0, 1, 0];
    let right = cross3(forward, worldUp);
    if (len3(right) < 1e-6) {
      worldUp = [0, 0, -1];
      right = cross3(forward, worldUp);
    }
    right = normalize3(right);
    if (!right) return null;
    const up = normalize3(cross3(right, forward));
    if (!up) return null;
    return { forward, right, up };
  };

  // Validate numeric bounds, GPU float32 precision separation and matrix stability
  const isModelViewValid = (view, aspect = 1) => {
    if (!view || typeof view !== "object") return false;
    if (!Array.isArray(view.position) || view.position.length !== 3) return false;
    if (!Array.isArray(view.target) || view.target.length !== 3) return false;
    if (!Number.isFinite(aspect) || aspect <= 0) return false;
    if (!Number.isFinite(view.fov) || view.fov < MIN_FOV || view.fov > MAX_FOV) return false;
    for (let i = 0; i < 3; i++) {
      const p = view.position[i];
      const t = view.target[i];
      if (!Number.isFinite(p) || !Number.isFinite(t)) return false;
      if (Math.abs(p) > MAX_COORD || Math.abs(t) > MAX_COORD) return false;
    }
    const distance = len3(sub3(view.position, view.target));
    if (!Number.isFinite(distance) || distance <= MIN_DISTANCE) return false;
    const floatDistance = Math.hypot(
      Math.fround(view.position[0]) - Math.fround(view.target[0]),
      Math.fround(view.position[1]) - Math.fround(view.target[1]),
      Math.fround(view.position[2]) - Math.fround(view.target[2]),
    );
    if (!Number.isFinite(floatDistance) || floatDistance === 0) return false;
    const near = Math.max(MIN_DISTANCE, distance / 10000);
    const far = Math.max(100, distance * 100);
    if (!Number.isFinite(Math.fround(near)) || !Number.isFinite(Math.fround(far))) return false;
    if (Math.fround(near) <= 0 || Math.fround(far) <= Math.fround(near)) return false;
    const basis = computeBasis(view);
    if (!basis) return false;
    const tanHalf = Math.tan((view.fov * DEG_TO_RAD) / 2);
    if (!Number.isFinite(tanHalf) || tanHalf <= 0) return false;
    return true;
  };

  // Shift both camera and target on the target plane, preserving direction, distance and FOV
  const panModelView = (view, deltaX, deltaY, viewportHeight, aspect = 1) => {
    if (!isModelViewValid(view, aspect)) return view;
    if (!Number.isFinite(viewportHeight) || viewportHeight <= 0) return view;
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return view;
    const basis = computeBasis(view);
    if (!basis) return view;
    const distance = len3(sub3(view.position, view.target));
    const unitsPerPixel = (2 * distance * Math.tan((view.fov * DEG_TO_RAD) / 2)) / viewportHeight;
    const offset = add3(
      scale3(basis.right, -deltaX * unitsPerPixel),
      scale3(basis.up, deltaY * unitsPerPixel),
    );
    const next = {
      position: add3(view.position, offset),
      target: add3(view.target, offset),
      fov: view.fov,
    };
    return isModelViewValid(next, aspect) ? next : view;
  };

  // Orbit camera spherically around target, clamping polar angle away from gimbal poles
  const orbitModelView = (view, deltaX, deltaY, sensitivity = 0.01, aspect = 1) => {
    if (!isModelViewValid(view, aspect)) return view;
    if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return view;
    const offset = sub3(view.position, view.target);
    const radius = len3(offset);
    if (!Number.isFinite(radius) || radius <= MIN_DISTANCE) return view;
    const theta = Math.atan2(offset[0], offset[2]) - deltaX * sensitivity;
    const cosPhi = clamp(offset[1] / radius, -1, 1);
    const phi = clamp(Math.acos(cosPhi) - deltaY * sensitivity, 0.01, Math.PI - 0.01);
    const sinPhi = Math.sin(phi);
    const next = {
      position: [
        view.target[0] + radius * sinPhi * Math.sin(theta),
        view.target[1] + radius * Math.cos(phi),
        view.target[2] + radius * sinPhi * Math.cos(theta),
      ],
      target: cloneVec(view.target),
      fov: view.fov,
    };
    return isModelViewValid(next, aspect) ? next : view;
  };

  // Zoom along the camera-to-target ray with exponential smoothing
  const zoomModelView = (view, deltaY, minDistance = 0.01, maxDistance = 1e6, aspect = 1) => {
    if (!isModelViewValid(view, aspect) || !Number.isFinite(deltaY)) return view;
    const offset = sub3(view.position, view.target);
    const distance = len3(offset);
    const factor = Math.exp(clamp(deltaY * 0.001, -1, 1));
    const nextDistance = clamp(distance * factor, Math.max(MIN_DISTANCE, minDistance), Math.min(MAX_COORD, maxDistance));
    const dir = scale3(offset, nextDistance / distance);
    const next = {
      position: add3(view.target, dir),
      target: cloneVec(view.target),
      fov: view.fov,
    };
    return isModelViewValid(next, aspect) ? next : view;
  };

  const anglesToCameraView = (rx = DEFAULT_RX, ry = DEFAULT_RY, _rz = 0, scale = 100, fov = DEFAULT_FOV, aspect = 1, baseDistance = null) => {
    const safeFov = Number.isFinite(fov) ? clamp(fov, MIN_FOV, MAX_FOV) : DEFAULT_FOV;
    const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
    const safeScale = Number.isFinite(scale) && scale > 0 ? clamp(scale, 10, 400) : 100;
    const fovRad = safeFov * DEG_TO_RAD;
    const narrow = safeAspect < 1 ? 2 * Math.atan(Math.tan(fovRad / 2) * safeAspect) : fovRad;
    const fitDistance = baseDistance && Number.isFinite(baseDistance) && baseDistance > MIN_DISTANCE
      ? baseDistance
      : 1.04 / Math.sin(narrow / 2);
    const distance = clamp(fitDistance * (100 / safeScale), MIN_DISTANCE * 10, MAX_COORD * 0.1);
    const rxRad = (Number.isFinite(rx) ? rx : DEFAULT_RX) * DEG_TO_RAD;
    const ryRad = (Number.isFinite(ry) ? ry : DEFAULT_RY) * DEG_TO_RAD;
    const cosX = Math.cos(rxRad);
    return {
      position: [
        -distance * cosX * Math.sin(ryRad),
        distance * Math.sin(rxRad),
        distance * cosX * Math.cos(ryRad),
      ],
      target: [0, 0, 0],
      fov: safeFov,
    };
  };

  const wrapAngle = (deg) => {
    let v = ((deg + 180) % 360 + 360) % 360 - 180;
    if (Object.is(v, -0)) v = 0;
    return v;
  };

  const cameraViewToAngles = (view, aspect = 1, baseDistance = null) => {
    if (!isModelViewValid(view, aspect)) return null;
    const offset = sub3(view.position, view.target);
    const distance = len3(offset);
    const safeFov = clamp(view.fov, MIN_FOV, MAX_FOV);
    const fovRad = safeFov * DEG_TO_RAD;
    const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
    const narrow = safeAspect < 1 ? 2 * Math.atan(Math.tan(fovRad / 2) * safeAspect) : fovRad;
    const fitDistance = baseDistance && Number.isFinite(baseDistance) && baseDistance > MIN_DISTANCE
      ? baseDistance
      : 1.04 / Math.sin(narrow / 2);
    const scale = clamp(Math.round((fitDistance / distance) * 100), 10, 400);
    const ry = wrapAngle(Math.atan2(-offset[0], offset[2]) * RAD_TO_DEG);
    const rx = wrapAngle(Math.asin(clamp(offset[1] / distance, -1, 1)) * RAD_TO_DEG);
    return {
      rx: Math.round(rx * 10) / 10,
      ry: Math.round(ry * 10) / 10,
      fov: Math.round(safeFov * 10) / 10,
      scale,
    };
  };

  const computeAutoFrame = (bounds, aspect = 1, fov = DEFAULT_FOV) => {
    const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
    const safeFov = Number.isFinite(fov) ? clamp(fov, MIN_FOV, MAX_FOV) : DEFAULT_FOV;
    let center = [0, 0, 0];
    let radius = 1;
    if (bounds && Array.isArray(bounds.min) && Array.isArray(bounds.max) && bounds.min.length === 3 && bounds.max.length === 3) {
      const valid = bounds.min.every(Number.isFinite) && bounds.max.every(Number.isFinite);
      if (valid) {
        center = [
          (bounds.min[0] + bounds.max[0]) / 2,
          (bounds.min[1] + bounds.max[1]) / 2,
          (bounds.min[2] + bounds.max[2]) / 2,
        ];
        const dx = bounds.max[0] - bounds.min[0];
        const dy = bounds.max[1] - bounds.min[1];
        const dz = bounds.max[2] - bounds.min[2];
        radius = Math.max(0.001, Math.hypot(dx, dy, dz) / 2);
      }
    } else if (bounds && Array.isArray(bounds.center) && bounds.center.length === 3 && bounds.center.every(Number.isFinite)) {
      center = cloneVec(bounds.center);
      if (Number.isFinite(bounds.radius) && bounds.radius > 0) radius = bounds.radius;
    }
    const fovRad = safeFov * DEG_TO_RAD;
    const narrow = safeAspect < 1 ? 2 * Math.atan(Math.tan(fovRad / 2) * safeAspect) : fovRad;
    const distance = Math.max(MIN_DISTANCE * 10, (radius * 1.04) / Math.sin(narrow / 2));
    const rxRad = DEFAULT_RX * DEG_TO_RAD;
    const ryRad = DEFAULT_RY * DEG_TO_RAD;
    const cosX = Math.cos(rxRad);
    return {
      position: [
        center[0] - distance * cosX * Math.sin(ryRad),
        center[1] + distance * Math.sin(rxRad),
        center[2] + distance * cosX * Math.cos(ryRad),
      ],
      target: center,
      fov: safeFov,
    };
  };

  const viewsEqual = (a, b) => {
    if (!a || !b) return false;
    const eps = 1e-6;
    if (Math.abs(a.fov - b.fov) > eps) return false;
    for (let i = 0; i < 3; i++) {
      if (Math.abs(a.position[i] - b.position[i]) > eps) return false;
      if (Math.abs(a.target[i] - b.target[i]) > eps) return false;
    }
    return true;
  };

  // Independent draft camera session: Apply commits once, Cancel or Esc discards cleanly
  const createDraftSession = (initialView = null, options = {}) => {
    const getAspect = typeof options.getAspect === "function" ? options.getAspect : () => options.aspect ?? 1;
    let baseline = initialView && isModelViewValid(initialView, getAspect()) ? cloneView(initialView) : computeAutoFrame(null, getAspect(), DEFAULT_FOV);
    let draft = null;
    let generation = 0;

    const notify = () => {
      options.onChange?.(session.getState());
    };

    const session = {
      open(view) {
        const aspect = getAspect();
        const source = view && isModelViewValid(view, aspect) ? view : baseline;
        baseline = cloneView(source);
        draft = cloneView(source);
        generation++;
        notify();
        return cloneView(draft);
      },
      isOpen: () => draft !== null,
      isDirty: () => draft !== null && !viewsEqual(draft, baseline),
      isValid: () => isModelViewValid(draft ?? baseline, getAspect()),
      getGeneration: () => generation,
      getInitial: () => cloneView(baseline),
      getDraft: () => (draft ? cloneView(draft) : null),
      getCurrent: () => cloneView(draft ?? baseline),
      getState() {
        const active = draft !== null;
        const current = draft ?? baseline;
        const valid = isModelViewValid(current, getAspect());
        return {
          open: active,
          dirty: active && !viewsEqual(draft, baseline),
          valid,
          view: cloneView(current),
          generation,
        };
      },
      setBaseline(view, { silent = false } = {}) {
        const aspect = getAspect();
        if (view && isModelViewValid(view, aspect)) {
          if (viewsEqual(baseline, view)) return;
          baseline = cloneView(view);
          if (!draft && !silent) notify();
        }
      },
      update(nextOrUpdater) {
        if (draft === null) session.open(baseline);
        const next = typeof nextOrUpdater === "function" ? nextOrUpdater(cloneView(draft)) : nextOrUpdater;
        if (!next || typeof next !== "object") return cloneView(draft);
        draft = {
          position: Array.isArray(next.position) ? next.position.map(Number) : cloneVec(draft.position),
          target: Array.isArray(next.target) ? next.target.map(Number) : cloneVec(draft.target),
          fov: Number(next.fov),
        };
        notify();
        return cloneView(draft);
      },
      pan(deltaX, deltaY, viewportHeight, aspect = getAspect()) {
        if (draft === null) session.open(baseline);
        draft = panModelView(draft, deltaX, deltaY, viewportHeight, aspect);
        notify();
        return cloneView(draft);
      },
      orbit(deltaX, deltaY, sensitivity = 0.01, aspect = getAspect()) {
        if (draft === null) session.open(baseline);
        draft = orbitModelView(draft, deltaX, deltaY, sensitivity, aspect);
        notify();
        return cloneView(draft);
      },
      zoom(deltaY, minDistance = 0.01, maxDistance = 1e6, aspect = getAspect()) {
        if (draft === null) session.open(baseline);
        draft = zoomModelView(draft, deltaY, minDistance, maxDistance, aspect);
        notify();
        return cloneView(draft);
      },
      autoFrame(bounds, aspect = getAspect(), fov = (draft ?? baseline).fov) {
        if (draft === null) session.open(baseline);
        draft = computeAutoFrame(bounds, aspect, fov);
        notify();
        return cloneView(draft);
      },
      reset(bounds = null, aspect = getAspect(), fov = DEFAULT_FOV) {
        if (draft === null) session.open(baseline);
        draft = computeAutoFrame(bounds, aspect, fov);
        notify();
        return cloneView(draft);
      },
      apply() {
        if (draft === null) return null;
        if (!isModelViewValid(draft, getAspect())) return null;
        const committed = cloneView(draft);
        baseline = cloneView(committed);
        draft = null;
        generation++;
        options.onApply?.(committed);
        notify();
        return committed;
      },
      cancel() {
        if (draft === null) return false;
        draft = null;
        generation++;
        options.onCancel?.(cloneView(baseline));
        notify();
        return true;
      },
      handleKeyDown(event) {
        if (!event || draft === null) return false;
        if (event.key === "Escape") {
          event.preventDefault?.();
          event.stopPropagation?.();
          session.cancel();
          return true;
        }
        return false;
      },
    };
    return session;
  };

  // Bind orbit (left-drag), pan (Shift+middle or right-drag) and zoom (wheel) gestures
  const bindViewportGestures = (target, handlers = {}) => {
    if (!target || typeof target.addEventListener !== "function") return () => {};
    let drag = null;

    const getMode = (event) => {
      if (event.button === 1 && event.shiftKey) return "pan";
      if (event.button === 2) return "pan";
      if (event.button === 0) return "orbit";
      return null;
    };

    const onPointerDown = (event) => {
      if (drag) return;
      const mode = getMode(event);
      if (!mode) return;
      if (handlers.shouldStart && !handlers.shouldStart(mode, event)) return;
      event.preventDefault?.();
      try { target.setPointerCapture?.(event.pointerId); } catch {}
      const rect = target.getBoundingClientRect ? target.getBoundingClientRect() : { height: target.clientHeight || 168 };
      drag = {
        pointerId: event.pointerId,
        mode,
        lastX: event.clientX,
        lastY: event.clientY,
        height: Math.max(1, rect.height || 168),
      };
      handlers.onGestureStart?.(mode, event);
    };

    const onPointerMove = (event) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.lastX;
      const dy = event.clientY - drag.lastY;
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      if (!dx && !dy) return;
      if (drag.mode === "pan") handlers.onPan?.(dx, dy, drag.height, event);
      else handlers.onOrbit?.(dx, dy, event);
    };

    const finishDrag = (event) => {
      if (!drag) return;
      if (event && drag.pointerId !== event.pointerId) return;
      const id = drag.pointerId;
      const mode = drag.mode;
      drag = null;
      try { if (target.hasPointerCapture?.(id)) target.releasePointerCapture?.(id); } catch {}
      handlers.onGestureEnd?.(mode, event);
    };

    const onWheel = (event) => {
      if (handlers.shouldZoom && !handlers.shouldZoom(event)) return;
      event.preventDefault?.();
      event.stopPropagation?.();
      handlers.onZoom?.(event.deltaY, event);
    };

    const onAuxClick = (event) => {
      if (event.button === 1) event.preventDefault?.();
    };

    const onContextMenu = (event) => {
      if (handlers.allowContextMenu) return;
      event.preventDefault?.();
    };

    target.addEventListener("pointerdown", onPointerDown);
    target.addEventListener("pointermove", onPointerMove);
    target.addEventListener("pointerup", finishDrag);
    target.addEventListener("pointercancel", finishDrag);
    target.addEventListener("lostpointercapture", finishDrag);
    target.addEventListener("wheel", onWheel, { passive: false });
    target.addEventListener("auxclick", onAuxClick);
    target.addEventListener("contextmenu", onContextMenu);

    return () => {
      drag = null;
      target.removeEventListener("pointerdown", onPointerDown);
      target.removeEventListener("pointermove", onPointerMove);
      target.removeEventListener("pointerup", finishDrag);
      target.removeEventListener("pointercancel", finishDrag);
      target.removeEventListener("lostpointercapture", finishDrag);
      target.removeEventListener("wheel", onWheel);
      target.removeEventListener("auxclick", onAuxClick);
      target.removeEventListener("contextmenu", onContextMenu);
    };
  };

  const CHEVRON_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 6.75 8 9.25l2.5-2.5"/></svg>`;

  const roundDisplay = (value) => (Number.isFinite(value) ? String(Math.round(value * 100) / 100) : "");

  // Bind horizontal pointer-drag scrubbing with pointer capture (ew-resize cursor)
  const attachScrub = (label, { getValue, setValue, min = -Infinity, max = Infinity, step = 1, sensitivity = 0.5, onStart, onEnd }) => {
    if (!label || typeof label.addEventListener !== "function") return () => {};
    let drag = null;

    const roundStep = (val) => {
      const snapped = Math.round(val / step) * step;
      return step < 1 ? Math.round(snapped * 100) / 100 : snapped;
    };

    const onPointerDown = (event) => {
      if (event.button !== 0 || drag) return;
      event.preventDefault?.();
      try { label.setPointerCapture?.(event.pointerId); } catch {}
      const start = Number(getValue());
      drag = {
        pointerId: event.pointerId,
        lastX: event.clientX,
        value: Number.isFinite(start) ? start : 0,
      };
      onStart?.(event);
    };

    const onPointerMove = (event) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.lastX;
      if (!dx) return;
      drag.lastX = event.clientX;
      const mult = event.shiftKey ? 4 : event.altKey ? 0.25 : 1;
      drag.value = clamp(drag.value + dx * sensitivity * mult, min, max);
      setValue(roundStep(drag.value));
    };

    const finish = (event) => {
      if (!drag) return;
      if (event && drag.pointerId !== event.pointerId) return;
      const id = drag.pointerId;
      drag = null;
      try { if (label.hasPointerCapture?.(id)) label.releasePointerCapture?.(id); } catch {}
      onEnd?.(event);
    };

    label.addEventListener("pointerdown", onPointerDown);
    label.addEventListener("pointermove", onPointerMove);
    label.addEventListener("pointerup", finish);
    label.addEventListener("pointercancel", finish);
    label.addEventListener("lostpointercapture", finish);

    return () => {
      drag = null;
      label.removeEventListener("pointerdown", onPointerDown);
      label.removeEventListener("pointermove", onPointerMove);
      label.removeEventListener("pointerup", finish);
      label.removeEventListener("pointercancel", finish);
      label.removeEventListener("lostpointercapture", finish);
    };
  };

  // Build compact Figma UI3 camera section without heavy modal backdrop
  const buildCameraSection = (options = {}) => {
    const doc = options.document ?? (typeof document !== "undefined" ? document : null);
    if (!doc) throw new Error("buildCameraSection requires a document");

    const section = doc.createElement("div");
    section.className = "pigma-camera-section";
    section.setAttribute("data-pigma-camera-section", "");

    const head = section.appendChild(doc.createElement("div"));
    head.className = "section with-action pigma-camera-head";

    const title = head.appendChild(doc.createElement("span"));
    title.className = "pigma-camera-title";
    title.textContent = "相机视角";

    const actions = head.appendChild(doc.createElement("div"));
    actions.className = "pigma-camera-actions";
    actions.hidden = !!options.globalActions;

    const autoBtn = actions.appendChild(doc.createElement("button"));
    autoBtn.type = "button";
    autoBtn.className = "pigma-chip-btn";
    autoBtn.textContent = "自动取景";
    autoBtn.title = "自动计算并框选整个模型";
    autoBtn.addEventListener("click", () => options.onAutoFrame?.());

    const resetBtn = actions.appendChild(doc.createElement("button"));
    resetBtn.type = "button";
    resetBtn.className = "pigma-chip-btn";
    resetBtn.textContent = "重置取景";
    resetBtn.title = "恢复默认视角与取景";
    resetBtn.addEventListener("click", () => options.onReset?.());

    const draftBar = section.appendChild(doc.createElement("div"));
    draftBar.className = "pigma-camera-draft-bar";
    draftBar.hidden = true;

    const draftHint = draftBar.appendChild(doc.createElement("span"));
    draftHint.className = "pigma-camera-draft-hint";
    draftHint.textContent = "视角草稿未应用";

    const draftButtons = draftBar.appendChild(doc.createElement("div"));
    draftButtons.className = "pigma-camera-draft-buttons";

    const cancelBtn = draftButtons.appendChild(doc.createElement("button"));
    cancelBtn.type = "button";
    cancelBtn.className = "pigma-chip-btn";
    cancelBtn.textContent = "取消";
    cancelBtn.addEventListener("click", () => options.onCancel?.());

    const applyBtn = draftButtons.appendChild(doc.createElement("button"));
    applyBtn.type = "button";
    applyBtn.className = "pigma-chip-btn primary";
    applyBtn.textContent = "应用视角";
    applyBtn.addEventListener("click", () => options.onApply?.());

    const errorEl = section.appendChild(doc.createElement("div"));
    errorEl.className = "pigma-camera-error";
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = true;

    const inputs = { position: [], target: [], fov: null, fovRange: null };

    const emitField = (field, index, raw) => {
      const value = raw === "" ? NaN : Number(raw);
      options.onFieldChange?.(field, index, value);
    };

    // Always-visible FOV row with horizontal double-arrow scrub, range slider and numeric input
    const fovRow = section.appendChild(doc.createElement("div"));
    fovRow.className = "row plain pigma-camera-fov-row";
    const fovLabel = fovRow.appendChild(doc.createElement("span"));
    fovLabel.className = "label pigma-scrub-label";
    fovLabel.textContent = "视场角";
    fovLabel.title = "左右拖动调整视场角，按住 Shift 快速调节";
    const fovRange = fovRow.appendChild(doc.createElement("input"));
    fovRange.type = "range";
    fovRange.min = "5";
    fovRange.max = "120";
    fovRange.step = "1";
    fovRange.className = "pigma-fov-range";
    fovRange.setAttribute("aria-label", "视场角滑块");
    fovRange.addEventListener("pointerdown", () => options.onScrubStart?.());
    fovRange.addEventListener("input", () => {
      const v = Number(fovRange.value);
      fovInput.value = roundDisplay(v);
      options.onFieldChange?.("fov", 0, v);
    });
    fovRange.addEventListener("change", () => options.onScrubEnd?.());
    const fovInputWrap = fovRow.appendChild(doc.createElement("div"));
    fovInputWrap.className = "pigma-fov-input-wrap";
    const fovInput = fovInputWrap.appendChild(doc.createElement("input"));
    const fovMin = options.globalActions ? 5 : MIN_FOV;
    const fovMax = options.globalActions ? 120 : MAX_FOV;
    fovInput.type = "number";
    fovInput.min = String(fovMin);
    fovInput.max = String(fovMax);
    fovInput.step = "1";
    fovInput.className = "number pigma-fov-input";
    fovInput.setAttribute("aria-label", "视场角");
    fovInput.addEventListener("input", () => {
      const value = fovInput.value === "" ? NaN : Number(fovInput.value);
      options.onFieldChange?.("fov", 0, value >= fovMin && value <= fovMax ? value : NaN);
    });
    fovInput.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault?.();
      const cur = Number(fovInput.value);
      const base = Number.isFinite(cur) ? cur : DEFAULT_FOV;
      const next = clamp(base + (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1), fovMin, fovMax);
      fovInput.value = roundDisplay(next);
      fovRange.value = String(clamp(next, 5, 120));
      options.onFieldChange?.("fov", 0, next);
    });
    const fovUnit = fovInputWrap.appendChild(doc.createElement("span"));
    fovUnit.className = "pigma-fov-unit";
    fovUnit.textContent = "°";
    inputs.fov = fovInput;
    inputs.fovRange = fovRange;

    attachScrub(fovLabel, {
      getValue: () => {
        const parsed = Number(fovInput.value);
        return Number.isFinite(parsed) ? parsed : DEFAULT_FOV;
      },
      setValue: (next) => {
        fovInput.value = roundDisplay(next);
        fovRange.value = String(clamp(next, 5, 120));
        options.onFieldChange?.("fov", 0, next);
      },
      min: 5,
      max: 120,
      step: 1,
      sensitivity: 0.5,
      onStart: () => options.onScrubStart?.(),
      onEnd: () => options.onScrubEnd?.(),
    });

    const advancedToggle = section.appendChild(doc.createElement("button"));
    advancedToggle.type = "button";
    advancedToggle.className = "fold pigma-camera-advanced-toggle";
    advancedToggle.setAttribute("aria-expanded", "false");
    advancedToggle.textContent = "高级相机参数";
    if ("innerHTML" in advancedToggle) {
      advancedToggle.innerHTML = `<span>高级相机参数</span>${CHEVRON_SVG}`;
    }

    const advancedBody = section.appendChild(doc.createElement("div"));
    advancedBody.className = "pigma-camera-advanced";
    advancedBody.hidden = true;

    for (const [field, labelText, prefix] of [
      ["position", "相机位置", "相机"],
      ["target", "观察目标", "目标"],
    ]) {
      const group = advancedBody.appendChild(doc.createElement("div"));
      group.className = "pigma-camera-group";

      const groupLabel = group.appendChild(doc.createElement("div"));
      groupLabel.className = "pigma-camera-group-label";
      groupLabel.textContent = labelText;

      const grid = group.appendChild(doc.createElement("div"));
      grid.className = "pigma-axis-grid";

      ["X", "Y", "Z"].forEach((axis, index) => {
        const cell = grid.appendChild(doc.createElement("label"));
        cell.className = "pigma-axis-cell";
        const tag = cell.appendChild(doc.createElement("span"));
        tag.className = "pigma-axis-tag";
        tag.textContent = axis;
        tag.title = `左右拖动调整${prefix} ${axis}`;
        const input = cell.appendChild(doc.createElement("input"));
        input.type = "number";
        input.step = "0.1";
        input.className = "number pigma-axis-input";
        input.setAttribute("aria-label", `${prefix} ${axis}`);
        input.addEventListener("input", () => emitField(field, index, input.value));
        attachScrub(tag, {
          getValue: () => {
            const parsed = Number(input.value);
            return Number.isFinite(parsed) ? parsed : 0;
          },
          setValue: (next) => {
            input.value = roundDisplay(next);
            options.onFieldChange?.(field, index, next);
          },
          min: -1e6,
          max: 1e6,
          step: 0.05,
          sensitivity: 0.04,
          onStart: () => options.onScrubStart?.(),
          onEnd: () => options.onScrubEnd?.(),
        });
        inputs[field].push(input);
      });
    }

    const gestureHint = advancedBody.appendChild(doc.createElement("div"));
    gestureHint.className = "pigma-camera-gesture-hint";
    gestureHint.textContent = "左键拖动旋转，Shift+中键或右键平移，滚轮缩放";

    let advancedOpen = false;
    const setAdvanced = (open) => {
      advancedOpen = !!open;
      advancedBody.hidden = !advancedOpen;
      advancedToggle.setAttribute("aria-expanded", String(advancedOpen));
    };
    advancedToggle.addEventListener("click", () => setAdvanced(!advancedOpen));
    if (options.initialAdvanced) setAdvanced(true);

    const setDraftState = ({ open = false, dirty = false, valid = true, error = "" } = {}) => {
      draftBar.hidden = !!options.globalActions || !(open && dirty);
      applyBtn.disabled = !valid;
      const message = error || (!valid ? `请输入有效视角：坐标绝对值不超过 1e12，相机不能与目标重合，视场角须为 ${fovMin}–${fovMax}°` : "");
      errorEl.textContent = message;
      errorEl.hidden = !message;
    };

    const sync = (view, state = {}) => {
      if (view && Array.isArray(view.position) && Array.isArray(view.target)) {
        const active = doc.activeElement;
        for (let i = 0; i < 3; i++) {
          if (inputs.position[i] !== active) inputs.position[i].value = roundDisplay(view.position[i]);
          if (inputs.target[i] !== active) inputs.target[i].value = roundDisplay(view.target[i]);
        }
        if (inputs.fov !== active) inputs.fov.value = roundDisplay(view.fov);
        if (inputs.fovRange !== active && Number.isFinite(view.fov)) {
          inputs.fovRange.value = String(clamp(Math.round(view.fov), 5, 120));
        }
      }
      setDraftState(state);
    };

    return {
      element: section,
      inputs,
      labels: { fovLabel },
      buttons: { autoBtn, resetBtn, applyBtn, cancelBtn, advancedToggle },
      sync,
      setDraftState,
      setAdvanced,
      isAdvanced: () => advancedOpen,
    };
  };

  const api = {
    MAX_COORD,
    MIN_DISTANCE,
    MIN_FOV,
    MAX_FOV,
    isModelViewValid,
    panModelView,
    orbitModelView,
    zoomModelView,
    computeAutoFrame,
    anglesToCameraView,
    cameraViewToAngles,
    createDraftSession,
    bindViewportGestures,
    attachScrub,
    buildCameraSection,
  };

  if (typeof globalThis !== "undefined") globalThis.__pigma3dView = api;
  if (typeof window !== "undefined") window.__pigma3dView = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
