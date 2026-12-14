// @ts-check
/* global window, document -- used inside the init script and page.evaluate callbacks, which run in the browser */
// On-screen direction for the demo video: an animated cursor that glides to each click, a
// highlight ring, smooth scrolling, and zoom.
//
// Zoom uses the DevTools viewport override (Emulation.setDeviceMetricsOverride `viewport`):
// Chrome re-renders the chosen page rectangle at the zoom scale, so zoomed text stays crisp,
// and the page itself does not notice (no resize, fixed-position elements such as the
// permission card stay where they are). The rectangle is in document coordinates and does
// not follow scrolling, so we only zoom while nothing scrolls and never click while zoomed.

/** @typedef {import("playwright").Page} Page */
/** @typedef {import("playwright").Locator} Locator */
/** @typedef {import("playwright").CDPSession} CDPSession */
/** @typedef {{x: number, y: number, width: number, height: number}} Rectangle */
/** @typedef {{x: number, y: number}} Point */
/** @typedef {{x: number, y: number, width: number}} ZoomWindow document coordinates; height follows the 16:9 viewport */

/** Height at the bottom of the video kept clear for the caption bar when framing a zoom. */
export const CAPTION_SAFE_BOTTOM_PIXELS = 150;
const DEFAULT_ZOOM_MILLISECONDS = 650;
const DEFAULT_GLIDE_MILLISECONDS = 750;
const ZOOM_FRAME_INTERVAL_MILLISECONDS = 16;
const SCROLL_SETTLE_TIMEOUT_MILLISECONDS = 4_000;

/**
 * Runs in every top-level document (context.addInitScript) and exposes window.__demoOverlays.
 * Everything is built with DOM calls and inline styles, nothing parsed from HTML, so it works
 * under the sites' Trusted Types policy as well. The layer is attached to <html>, outside
 * <body>, so the permission card's "make the background inert" never touches it.
 */
function installDemoOverlays() {
  if (window.top !== window) return;
  const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
  // DESIGN.md v2: gold marks the action, with an ink edge so it reads on the dark band and on white.
  const HIGHLIGHT_COLOUR = "#F4C20D";
  const INK_COLOUR = "#111311";
  /** @type {HTMLDivElement | null} */
  let overlayLayer = null;
  /** @type {HTMLDivElement | null} */
  let cursorElement = null;
  let cursorPosition = { x: 0, y: 0 };

  function ensureOverlayLayer() {
    if (overlayLayer?.isConnected) return overlayLayer;
    overlayLayer = document.createElement("div");
    overlayLayer.setAttribute("aria-hidden", "true");
    Object.assign(overlayLayer.style, { position: "fixed", inset: "0", pointerEvents: "none", zIndex: "2147483647", overflow: "hidden" });
    document.documentElement.append(overlayLayer);
    return overlayLayer;
  }

  function ensureCursor() {
    if (cursorElement?.isConnected) return cursorElement;
    cursorElement = document.createElement("div");
    Object.assign(cursorElement.style, {
      position: "absolute",
      left: "0",
      top: "0",
      width: "34px",
      height: "40px",
      transform: `translate(${cursorPosition.x}px, ${cursorPosition.y}px)`,
      filter: "drop-shadow(0 3px 5px rgba(0,0,0,0.35))",
      willChange: "transform",
    });
    const svg = document.createElementNS(SVG_NAMESPACE, "svg");
    svg.setAttribute("viewBox", "0 0 24 28");
    svg.setAttribute("width", "34");
    svg.setAttribute("height", "40");
    const arrow = document.createElementNS(SVG_NAMESPACE, "path");
    arrow.setAttribute("d", "M2 1.5 L2 22 L7.4 17.1 L11 25.3 L14.6 23.7 L11.1 15.7 L18.4 15.7 Z");
    arrow.setAttribute("fill", "#FFFFFF");
    arrow.setAttribute("stroke", INK_COLOUR);
    arrow.setAttribute("stroke-width", "1.6");
    arrow.setAttribute("stroke-linejoin", "round");
    svg.append(arrow);
    cursorElement.append(svg);
    ensureOverlayLayer().append(cursorElement);
    return cursorElement;
  }

  /** @type {any} */ (window).__demoOverlays = {
    /** @param {number} x @param {number} y */
    placeCursor(x, y) {
      cursorPosition = { x, y };
      const cursor = ensureCursor();
      cursor.style.transition = "none";
      cursor.style.transform = `translate(${x}px, ${y}px)`;
    },
    /** @param {number} x @param {number} y @param {number} milliseconds */
    glideCursor(x, y, milliseconds) {
      cursorPosition = { x, y };
      const cursor = ensureCursor();
      cursor.style.transition = `transform ${milliseconds}ms cubic-bezier(0.45, 0, 0.2, 1)`;
      cursor.style.transform = `translate(${x}px, ${y}px)`;
    },
    pressCursor() {
      const cursor = ensureCursor();
      cursor.animate([{ scale: "1" }, { scale: "0.82" }, { scale: "1" }], { duration: 260, easing: "ease-out" });
      const ripple = document.createElement("div");
      Object.assign(ripple.style, {
        position: "absolute",
        left: `${cursorPosition.x - 26}px`,
        top: `${cursorPosition.y - 26}px`,
        width: "52px",
        height: "52px",
        borderRadius: "50%",
        border: `4px solid ${HIGHLIGHT_COLOUR}`,
        outline: `2px solid ${INK_COLOUR}`,
        boxSizing: "border-box",
      });
      ensureOverlayLayer().insertBefore(ripple, cursor);
      ripple.animate([{ transform: "scale(0.3)", opacity: 0.95 }, { transform: "scale(1.35)", opacity: 0 }], { duration: 520, easing: "ease-out" }).finished.then(() => ripple.remove());
    },
    /**
     * @param {{x: number, y: number, width: number, height: number}} rectangle viewport coordinates
     * @param {boolean} dimOthers darken everything outside the ring (one ring at a time)
     */
    showRing(rectangle, dimOthers) {
      const padding = 8;
      const ring = document.createElement("div");
      ring.dataset.demoRing = "true";
      Object.assign(ring.style, {
        position: "absolute",
        left: `${rectangle.x - padding}px`,
        top: `${rectangle.y - padding}px`,
        width: `${rectangle.width + padding * 2}px`,
        height: `${rectangle.height + padding * 2}px`,
        border: `4px solid ${HIGHLIGHT_COLOUR}`,
        borderRadius: "10px",
        boxSizing: "border-box",
        boxShadow: dimOthers ? `0 0 0 3px ${INK_COLOUR}, 0 0 0 200vmax rgba(17,19,17,0.32)` : `0 0 0 3px ${INK_COLOUR}`,
      });
      ensureOverlayLayer().insertBefore(ring, cursorElement?.isConnected ? cursorElement : null);
      ring.animate([{ opacity: 0, transform: "scale(1.06)" }, { opacity: 1, transform: "scale(1)" }], { duration: 380, easing: "ease-out" });
    },
    clearRings() {
      for (const ring of document.querySelectorAll("[data-demo-ring]")) {
        ring.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250, easing: "ease-in" }).finished.then(() => ring.remove());
      }
    },
  };
}

/**
 * Adds the overlay layer to every page the context opens (including the Verify tab).
 * @param {import("playwright").BrowserContext} context
 */
export async function installOverlaysInEveryPage(context) {
  await context.addInitScript(installDemoOverlays);
}

/** @param {number} progress 0..1 */
function easeInOutCubic(progress) {
  return progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
}

/** @param {number} milliseconds */
export function pause(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Smallest rectangle around all the given ones.
 * @param {Rectangle[]} rectangles
 * @returns {Rectangle}
 */
export function unionOfRectangles(rectangles) {
  if (rectangles.length === 0) throw new Error("unionOfRectangles: no rectangles.");
  const left = Math.min(...rectangles.map((rectangle) => rectangle.x));
  const top = Math.min(...rectangles.map((rectangle) => rectangle.y));
  const right = Math.max(...rectangles.map((rectangle) => rectangle.x + rectangle.width));
  const bottom = Math.max(...rectangles.map((rectangle) => rectangle.y + rectangle.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The on-screen box of a visible element, in viewport coordinates.
 * @param {Locator} locator
 * @param {string} description used in the error when it is not on screen
 * @returns {Promise<Rectangle>}
 */
export async function boxOf(locator, description) {
  const box = await locator.boundingBox({ timeout: 10_000 });
  if (!box) throw new Error(`${description} is not visible on the page.`);
  return box;
}

/**
 * The box around the first occurrence of some text inside an element (e.g. one line of the
 * permission card's request text), in viewport coordinates.
 * @param {Locator} locator
 * @param {string} text
 * @returns {Promise<Rectangle>}
 */
export async function boxOfTextInside(locator, text) {
  const rectangle = await locator.evaluate((element, searchedText) => {
    const walker = document.createTreeWalker(element, 4 /* NodeFilter.SHOW_TEXT */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = (node.textContent ?? "").indexOf(searchedText);
      if (index === -1) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + searchedText.length);
      const box = range.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    }
    return null;
  }, text);
  if (!rectangle) throw new Error(`Text ${JSON.stringify(text)} was not found inside the element.`);
  return rectangle;
}

export class PageDirector {
  /** @type {Page} */
  page;
  #session;
  #viewport;
  #cursorPosition;
  /** @type {ZoomWindow | null} */
  #zoomWindow = null;

  /**
   * @param {Page} page
   * @param {CDPSession} session
   * @param {{width: number, height: number}} viewport
   * @param {Point} cursorPosition shared between pages, so the cursor carries on where it was
   */
  constructor(page, session, viewport, cursorPosition) {
    this.page = page;
    this.#session = session;
    this.#viewport = viewport;
    this.#cursorPosition = cursorPosition;
  }

  /**
   * @param {Page} page
   * @param {{width: number, height: number}} viewport
   * @param {Point} cursorPosition
   */
  static async forPage(page, viewport, cursorPosition) {
    const session = await page.context().newCDPSession(page);
    return new PageDirector(page, session, viewport, cursorPosition);
  }

  get isZoomed() {
    return this.#zoomWindow !== null;
  }

  showCursor() {
    return this.page.evaluate(({ x, y }) => /** @type {any} */ (window).__demoOverlays.placeCursor(x, y), this.#cursorPosition);
  }

  /**
   * @param {Point} target viewport coordinates
   * @param {number} [milliseconds]
   */
  async glideCursorTo(target, milliseconds = DEFAULT_GLIDE_MILLISECONDS) {
    await this.page.evaluate(({ x, y, duration }) => /** @type {any} */ (window).__demoOverlays.glideCursor(x, y, duration), { ...target, duration: milliseconds });
    this.#cursorPosition.x = target.x;
    this.#cursorPosition.y = target.y;
    await pause(milliseconds + 60);
  }

  /**
   * Scrolls the element into view (smoothly) if it is not already fully visible above the
   * caption area, glides the cursor to it, shows the press, then clicks it for real.
   * @param {Locator} locator
   * @param {string} description for errors
   * @param {{glideMilliseconds?: number}} [options]
   */
  async clickWithCursor(locator, description, { glideMilliseconds = DEFAULT_GLIDE_MILLISECONDS } = {}) {
    if (this.isZoomed) throw new Error(`Tried to click ${description} while zoomed in; zoom out first.`);
    await locator.waitFor({ state: "visible", timeout: 15_000 });
    await this.scrollIntoViewIfNeeded(locator);
    const box = await boxOf(locator, description);
    await this.glideCursorTo({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, glideMilliseconds);
    await this.page.evaluate(() => /** @type {any} */ (window).__demoOverlays.pressCursor());
    await pause(120);
    await locator.click({ timeout: 10_000 });
  }

  /**
   * @param {Locator} locator
   * @param {'start' | 'center' | 'end'} [block]
   */
  async scrollIntoViewIfNeeded(locator, block = "center") {
    const box = await boxOf(locator, "The element to scroll to");
    const isFullyVisible = box.y >= 0 && box.y + box.height <= this.#viewport.height - CAPTION_SAFE_BOTTOM_PIXELS;
    if (isFullyVisible) return;
    await locator.evaluate((element, scrollBlock) => element.scrollIntoView({ behavior: "smooth", block: scrollBlock }), block);
    await this.waitForScrollToSettle();
  }

  /** @param {number} documentY */
  async scrollToSmoothly(documentY) {
    await this.page.evaluate((top) => window.scrollTo({ top, behavior: "smooth" }), documentY);
    await this.waitForScrollToSettle();
  }

  async waitForScrollToSettle() {
    const deadline = Date.now() + SCROLL_SETTLE_TIMEOUT_MILLISECONDS;
    let previousScrollY = Number.NaN;
    let unchangedReadings = 0;
    while (Date.now() < deadline) {
      const scrollY = await this.page.evaluate(() => window.scrollY);
      unchangedReadings = scrollY === previousScrollY ? unchangedReadings + 1 : 0;
      if (unchangedReadings >= 3) return;
      previousScrollY = scrollY;
      await pause(80);
    }
    throw new Error("The page kept scrolling for more than 4 seconds.");
  }

  /**
   * @param {Rectangle} rectangle viewport coordinates
   * @param {{dimOthers?: boolean}} [options]
   */
  async showRing(rectangle, { dimOthers = false } = {}) {
    await this.page.evaluate(({ box, dim }) => /** @type {any} */ (window).__demoOverlays.showRing(box, dim), { box: rectangle, dim: dimOthers });
  }

  async clearRings() {
    await this.page.evaluate(() => /** @type {any} */ (window).__demoOverlays.clearRings());
    await pause(260);
  }

  /**
   * Zooms smoothly so the rectangle fills the frame above the caption area, up to maxScale.
   * @param {Rectangle} rectangle viewport coordinates
   * @param {{maxScale?: number, paddingPixels?: number, milliseconds?: number}} [options]
   */
  async zoomTo(rectangle, { maxScale = 2, paddingPixels = 40, milliseconds = DEFAULT_ZOOM_MILLISECONDS } = {}) {
    const { width: viewportWidth, height: viewportHeight } = this.#viewport;
    const usableHeight = viewportHeight - CAPTION_SAFE_BOTTOM_PIXELS;
    const { scrollX, scrollY } = await this.page.evaluate(() => ({ scrollX: window.scrollX, scrollY: window.scrollY }));
    const fittingScale = Math.min(viewportWidth / (rectangle.width + paddingPixels * 2), usableHeight / (rectangle.height + paddingPixels * 2));
    const scale = Math.max(1, Math.min(maxScale, fittingScale));
    const windowWidth = viewportWidth / scale;
    const windowHeight = viewportHeight / scale;
    const centreX = scrollX + rectangle.x + rectangle.width / 2;
    const centreY = scrollY + rectangle.y + rectangle.height / 2;
    // Centre the target in the area above the caption bar, but never show anything outside
    // the current viewport (it may not be rendered).
    const windowX = clamp(centreX - windowWidth / 2, scrollX, scrollX + viewportWidth - windowWidth);
    const windowY = clamp(centreY - usableHeight / 2 / scale, scrollY, scrollY + viewportHeight - windowHeight);
    await this.#animateZoomWindow({ x: windowX, y: windowY, width: windowWidth }, milliseconds);
  }

  /** @param {{milliseconds?: number}} [options] */
  async zoomOut({ milliseconds = DEFAULT_ZOOM_MILLISECONDS } = {}) {
    if (!this.#zoomWindow) return;
    const { scrollX, scrollY } = await this.page.evaluate(() => ({ scrollX: window.scrollX, scrollY: window.scrollY }));
    await this.#animateZoomWindow({ x: scrollX, y: scrollY, width: this.#viewport.width }, milliseconds);
    await this.#session.send("Emulation.setDeviceMetricsOverride", { width: this.#viewport.width, height: this.#viewport.height, deviceScaleFactor: 1, mobile: false });
    this.#zoomWindow = null;
  }

  /**
   * @param {ZoomWindow} targetWindow
   * @param {number} milliseconds
   */
  async #animateZoomWindow(targetWindow, milliseconds) {
    const { scrollX, scrollY } = await this.page.evaluate(() => ({ scrollX: window.scrollX, scrollY: window.scrollY }));
    const startWindow = this.#zoomWindow ?? { x: scrollX, y: scrollY, width: this.#viewport.width };
    const startTime = performance.now();
    for (;;) {
      const progress = Math.min(1, (performance.now() - startTime) / milliseconds);
      const eased = easeInOutCubic(progress);
      // Interpolate the scale on a log axis so zooming in and out feel equally fast.
      const width = Math.exp(Math.log(startWindow.width) + (Math.log(targetWindow.width) - Math.log(startWindow.width)) * eased);
      const currentWindow = { x: startWindow.x + (targetWindow.x - startWindow.x) * eased, y: startWindow.y + (targetWindow.y - startWindow.y) * eased, width };
      await this.#applyZoomWindow(currentWindow);
      if (progress >= 1) return;
      await pause(ZOOM_FRAME_INTERVAL_MILLISECONDS);
    }
  }

  /** @param {ZoomWindow} zoomWindow */
  async #applyZoomWindow(zoomWindow) {
    const scale = this.#viewport.width / zoomWindow.width;
    await this.#session.send("Emulation.setDeviceMetricsOverride", {
      width: this.#viewport.width,
      height: this.#viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
      viewport: { x: zoomWindow.x, y: zoomWindow.y, width: zoomWindow.width, height: zoomWindow.width * (this.#viewport.height / this.#viewport.width), scale },
    });
    this.#zoomWindow = zoomWindow;
  }
}

/**
 * @param {number} value
 * @param {number} minimum
 * @param {number} maximum
 */
function clamp(value, minimum, maximum) {
  return Math.min(Math.max(value, minimum), maximum);
}
