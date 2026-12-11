// @ts-check
// Records one page at a time with the Chrome DevTools screencast (JPEG frames with the
// compositor's own timestamps). Playwright's recordVideo is a low-bitrate VP8 stream and
// blurs small text; these frames are near-lossless JPEGs at the page's real resolution.
// Chrome sends a frame only when the page repaints, so a frame lasts until the next one.

import { writeFileSync } from "node:fs";
import path from "node:path";

/** @typedef {import("playwright").Page} Page */
/** @typedef {import("playwright").CDPSession} CDPSession */
/** @typedef {{wallSeconds: number, filePath: string}} RecordedFrame */

const JPEG_QUALITY = 95;

export class ScreencastRecorder {
  /** @type {RecordedFrame[]} */
  frames = [];
  /** @type {CDPSession | null} */
  #activeSession = null;
  #framesDirectory;

  /** @param {string} framesDirectory an empty folder for the JPEG frames */
  constructor(framesDirectory) {
    this.#framesDirectory = framesDirectory;
  }

  /**
   * Stops recording the previous page (if any) and records this one from now on.
   * @param {Page} page
   * @param {{width: number, height: number}} frameSize
   */
  async recordPage(page, frameSize) {
    await this.stop();
    const session = await page.context().newCDPSession(page);
    session.on("Page.screencastFrame", (frame) => {
      // Frames still in flight from a page we switched away from are dropped.
      if (session !== this.#activeSession) return;
      const filePath = path.join(this.#framesDirectory, `${String(this.frames.length).padStart(6, "0")}.jpg`);
      writeFileSync(filePath, Buffer.from(frame.data, "base64"));
      this.frames.push({ wallSeconds: Number(frame.metadata.timestamp), filePath });
      session.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch((error) => {
        if (session === this.#activeSession) console.warn(`Screencast frame acknowledgement failed: ${error.message}`);
      });
    });
    this.#activeSession = session;
    await session.send("Page.startScreencast", { format: "jpeg", quality: JPEG_QUALITY, maxWidth: frameSize.width, maxHeight: frameSize.height, everyNthFrame: 1 });
  }

  async stop() {
    const session = this.#activeSession;
    if (!session) return;
    this.#activeSession = null;
    await session.send("Page.stopScreencast").catch(() => {
      // The page may already be closed; its frames so far are kept.
    });
    await session.detach().catch(() => {
      // Same: a closed page has no session left to detach.
    });
  }
}
