import type { SkipNoticeInfo } from "./skipper";

// The "Skipped sponsorship" toast. It lives inside the player element so it follows the
// player into fullscreen, and inside a shadow root so YouTube's CSS cannot restyle it.
// Everything from the model (the sponsor name) is set with textContent, never as HTML.

export const NOTICE_MS = 5000;

const STYLE = `
  :host { all: initial; }
  .toast {
    position: absolute; left: 12px; bottom: 80px; z-index: 1000;
    max-width: 280px; padding: 10px 12px; box-sizing: border-box;
    display: flex; align-items: center; gap: 12px;
    background: rgba(28, 28, 28, 0.92); color: #fff; border-radius: 8px;
    font: 13px/1.3 system-ui, sans-serif; pointer-events: auto;
  }
  .text { min-width: 0; }
  .title { font-weight: 600; }
  .detail { color: #ccc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  button {
    flex: none; padding: 4px 10px; border: 1px solid #fff; border-radius: 4px;
    background: transparent; color: #fff; font: inherit; cursor: pointer;
  }
  button:hover { background: rgba(255, 255, 255, 0.2); }
`;

// The player treats clicks and key presses as playback controls: keep ours to ourselves.
const ISOLATED_EVENTS = ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "keydown"];

export function formatSeconds(seconds: number): string {
  const n = Math.max(1, Math.round(seconds));
  return `${n} ${n === 1 ? "second" : "seconds"}`;
}

export function createNotice(getMount: () => Element | null, dismissMs = NOTICE_MS) {
  let host: HTMLElement | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function clear() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    host?.remove();
    host = null;
  }

  function show(info: SkipNoticeInfo) {
    clear(); // a new skip replaces the previous notice
    const mount = getMount();
    if (!mount) return;

    const el = document.createElement("div");
    for (const type of ISOLATED_EVENTS) el.addEventListener(type, (e) => e.stopPropagation());
    const root = el.attachShadow({ mode: "open" });

    const style = document.createElement("style");
    style.textContent = STYLE;
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.setAttribute("role", "status");

    const title = document.createElement("div");
    title.className = "title";
    title.textContent = "Skipped sponsorship";
    const detail = document.createElement("div");
    detail.className = "detail";
    detail.textContent = `${info.sponsor} · ${formatSeconds(info.seconds)}`;
    const text = document.createElement("div");
    text.className = "text";
    text.append(title, detail);

    const undo = document.createElement("button");
    undo.type = "button";
    undo.textContent = "Undo";
    undo.addEventListener("click", () => {
      info.onUndo();
      clear();
    });

    toast.append(text, undo);
    root.append(style, toast);
    mount.append(el);
    host = el;
    timer = setTimeout(clear, dismissMs);
  }

  return { show, clear };
}
