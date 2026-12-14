// @ts-check
// The "stage" ties the recorder, the timeline and the on-screen direction together: which page
// is being filmed, which beat is playing (and its caption), how long to hold it, and which
// waits are cut out of the video.

import { PageDirector, pause } from "./page-direction.mjs";
import { nowInWallSeconds } from "./timeline.mjs";

/** @typedef {import("./beat-script.mjs").Beat} Beat */
/** @typedef {import("./timeline.mjs").Timeline} Timeline */
/** @typedef {import("./screencast-recorder.mjs").ScreencastRecorder} ScreencastRecorder */
/** @typedef {import("playwright").Page} Page */

export class Stage {
  #timeline;
  #recorder;
  #viewport;
  /** Shared by every page's director, so the cursor carries on from where it was. */
  #cursorPosition = { x: 1100, y: 560 };
  /** @type {PageDirector | null} */
  #director = null;
  #beatStartWallSeconds = 0;

  /**
   * @param {Timeline} timeline
   * @param {ScreencastRecorder} recorder
   * @param {{width: number, height: number}} viewport
   */
  constructor(timeline, recorder, viewport) {
    this.#timeline = timeline;
    this.#recorder = recorder;
    this.#viewport = viewport;
  }

  get director() {
    if (!this.#director) throw new Error("Stage: no page is being filmed yet.");
    return this.#director;
  }

  get page() {
    return this.director.page;
  }

  get timeline() {
    return this.#timeline;
  }

  /**
   * Films this page from now on.
   * @param {Page} page
   * @param {{showCursor?: boolean}} [options]
   */
  async film(page, { showCursor = true } = {}) {
    // Headless Chromium only paints the page in front, and the screencast films what is painted.
    await page.bringToFront();
    await this.#recorder.recordPage(page, this.#viewport);
    this.#director = await PageDirector.forPage(page, this.#viewport, this.#cursorPosition);
    if (showCursor) await this.#director.showCursor();
  }

  /**
   * Plays one beat: marks it (cue sheet) and shows its caption, runs the choreography, then
   * holds until the beat has been on screen for its narration time. Errors name the beat.
   * @param {Beat} beat
   * @param {() => Promise<void>} choreography
   */
  async playBeat(beat, choreography) {
    this.#timeline.markBeat(beat.beatId, beat.narration);
    this.#timeline.markCaption(beat.captionText, beat.captionNumber);
    this.#beatStartWallSeconds = nowInWallSeconds();
    try {
      await choreography();
      await this.holdUntilBeatHasRun(beat.holdSeconds);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Beat "${beat.beatId}" failed: ${message}`, { cause: error });
    }
  }

  /**
   * Waits until the current beat has been on screen (cuts excluded) for this long.
   * @param {number} seconds
   */
  async holdUntilBeatHasRun(seconds) {
    const remainingSeconds = seconds - this.#timeline.keptSecondsSince(this.#beatStartWallSeconds);
    if (remainingSeconds > 0) await pause(remainingSeconds * 1000);
  }

  /**
   * Runs a wait that should not be on screen: it is cut from the video.
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<{result: T, waitedSeconds: number}>}
   */
  async cutWhile(task) {
    const startWallSeconds = nowInWallSeconds();
    this.#timeline.cut();
    const result = await task();
    this.#timeline.keep();
    return { result, waitedSeconds: nowInWallSeconds() - startWallSeconds };
  }
}
