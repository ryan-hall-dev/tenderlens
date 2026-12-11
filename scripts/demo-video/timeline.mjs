// @ts-check
// The demo video's timeline, in wall-clock seconds (the same clock as the screencast frame
// timestamps). The run is one long recording; waits we do not want on screen (the price check,
// the draft, the conformance run) are marked as cuts, and video time is wall time minus the
// cuts before it. Beats and captions are marks on the same clock, mapped to video time later.

/** @typedef {{beatId: string, narration: string, wallSeconds: number}} BeatMark */
/** @typedef {{captionText: string | null, captionNumber: number | null, wallSeconds: number}} CaptionMark */
/** @typedef {{startWallSeconds: number, endWallSeconds: number}} KeptInterval */

export function nowInWallSeconds() {
  return Date.now() / 1000;
}

export class Timeline {
  /** @type {KeptInterval[]} */
  #closedKeptIntervals = [];
  /** @type {number | null} */
  #openKeptIntervalStart = null;
  /** @type {BeatMark[]} */
  beats = [];
  /** @type {CaptionMark[]} */
  captions = [];

  /** Starts (or resumes after a cut) the footage that ends up in the video. */
  keep() {
    if (this.#openKeptIntervalStart !== null) throw new Error("Timeline.keep: footage is already being kept.");
    this.#openKeptIntervalStart = nowInWallSeconds();
  }

  /** Starts a cut: nothing from now until the next keep() is in the video. */
  cut() {
    if (this.#openKeptIntervalStart === null) throw new Error("Timeline.cut: nothing is being kept, so there is nothing to cut.");
    this.#closedKeptIntervals.push({ startWallSeconds: this.#openKeptIntervalStart, endWallSeconds: nowInWallSeconds() });
    this.#openKeptIntervalStart = null;
  }

  get isKeeping() {
    return this.#openKeptIntervalStart !== null;
  }

  /** The kept intervals so far, the open one closed at "now". */
  keptIntervals() {
    if (this.#openKeptIntervalStart === null) return [...this.#closedKeptIntervals];
    return [...this.#closedKeptIntervals, { startWallSeconds: this.#openKeptIntervalStart, endWallSeconds: nowInWallSeconds() }];
  }

  /**
   * @param {string} beatId
   * @param {string} narration
   */
  markBeat(beatId, narration) {
    const beat = { beatId, narration, wallSeconds: nowInWallSeconds() };
    this.beats.push(beat);
    return beat;
  }

  /**
   * Shows a caption from now until the next caption mark (null hides the caption bar).
   * @param {string | null} captionText
   * @param {number | null} [captionNumber]
   */
  markCaption(captionText, captionNumber = null) {
    const caption = { captionText, captionNumber, wallSeconds: nowInWallSeconds() };
    this.captions.push(caption);
    // Returned so a caption whose wording depends on what happens next (how long a cut wait
    // took) can be filled in afterwards.
    return caption;
  }

  /**
   * Seconds of kept footage between a wall time and now (cuts do not count).
   * @param {number} sinceWallSeconds
   */
  keptSecondsSince(sinceWallSeconds) {
    return this.keptIntervals().reduce((total, interval) => {
      const overlapStart = Math.max(interval.startWallSeconds, sinceWallSeconds);
      return total + Math.max(0, interval.endWallSeconds - overlapStart);
    }, 0);
  }

  /**
   * Video time of a wall time. A wall time inside a cut maps to the start of the next kept
   * interval (where the video resumes).
   * @param {number} wallSeconds
   */
  videoSecondsAt(wallSeconds) {
    let videoSeconds = 0;
    for (const interval of this.keptIntervals()) {
      if (wallSeconds <= interval.startWallSeconds) return videoSeconds;
      if (wallSeconds < interval.endWallSeconds) return videoSeconds + (wallSeconds - interval.startWallSeconds);
      videoSeconds += interval.endWallSeconds - interval.startWallSeconds;
    }
    return videoSeconds;
  }

  /**
   * Wall time shown at a video time.
   * @param {number} videoSeconds
   */
  wallSecondsAt(videoSeconds) {
    let remainingVideoSeconds = videoSeconds;
    const intervals = this.keptIntervals();
    for (const interval of intervals) {
      const intervalLength = interval.endWallSeconds - interval.startWallSeconds;
      if (remainingVideoSeconds < intervalLength) return interval.startWallSeconds + remainingVideoSeconds;
      remainingVideoSeconds -= intervalLength;
    }
    const lastInterval = intervals.at(-1);
    if (!lastInterval) throw new Error("Timeline.wallSecondsAt: nothing was kept.");
    return lastInterval.endWallSeconds;
  }

  totalVideoSeconds() {
    return this.keptIntervals().reduce((total, interval) => total + interval.endWallSeconds - interval.startWallSeconds, 0);
  }
}
