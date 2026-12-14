// @ts-check
/* global document -- used inside page.evaluate callbacks, which run in the browser */
// Turns the recorded frames and the timeline into the final MP4, plus the cue sheet.
// 1. Resample the frames to a constant 30 fps on the video clock (cuts removed): each output
//    frame shows the last screencast frame at or before its wall time.
// 2. ffmpeg pass 1: frames → near-lossless base video (frame sizes can differ by a pixel while
//    zoomed, so everything is scaled to 1920×1080 here).
// 3. ffmpeg pass 2: caption bars (transparent PNGs rendered with Overpass) faded in and out
//    over the base, encoded as H.264 yuv420p, CRF 18, no audio.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { REPOSITORY_ROOT } from "../build-env.mjs";

/** @typedef {import("./timeline.mjs").Timeline} Timeline */
/** @typedef {import("./screencast-recorder.mjs").RecordedFrame} RecordedFrame */
/** @typedef {{captionText: string, captionNumber: number | null, startVideoSeconds: number, endVideoSeconds: number}} CaptionSpan */

export const OUTPUT_FRAMES_PER_SECOND = 30;
const FFMPEG_EXECUTABLE = "/opt/homebrew/bin/ffmpeg";
const FFPROBE_EXECUTABLE = "/opt/homebrew/bin/ffprobe";
const VIDEO_COLOUR_TAGS = ["-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"];
const CAPTION_FADE_SECONDS = 0.2;
const MINIMUM_CAPTION_SECONDS = 0.5;
const FONTS_DIRECTORY = path.join(REPOSITORY_ROOT, "sites", "tenderlens", "fonts");

/**
 * Index of the last frame at or before the wall time (0 if the time is before every frame).
 * @param {RecordedFrame[]} frames sorted by wallSeconds
 * @param {number} wallSeconds
 */
function lastFrameIndexAtOrBefore(frames, wallSeconds) {
  let low = 0;
  let high = frames.length - 1;
  let found = 0;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (frames[middle].wallSeconds <= wallSeconds) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

/**
 * ffmpeg concat-demuxer list that plays the frames at a constant 30 fps on the video clock.
 * @param {Timeline} timeline
 * @param {RecordedFrame[]} frames
 */
export function buildConstantRateFrameList(timeline, frames) {
  if (frames.length === 0) throw new Error("No screencast frames were recorded.");
  const invalidFrame = frames.find((frame) => !Number.isFinite(frame.wallSeconds));
  if (invalidFrame) throw new Error(`Screencast frame ${invalidFrame.filePath} has no timestamp.`);
  const sortedFrames = [...frames].sort((first, second) => first.wallSeconds - second.wallSeconds);
  const outputFrameCount = Math.round(timeline.totalVideoSeconds() * OUTPUT_FRAMES_PER_SECOND);
  /** @type {{filePath: string, outputFrameCount: number}[]} */
  const runs = [];
  for (let outputFrameIndex = 0; outputFrameIndex < outputFrameCount; outputFrameIndex += 1) {
    const wallSeconds = timeline.wallSecondsAt(outputFrameIndex / OUTPUT_FRAMES_PER_SECOND);
    const { filePath } = sortedFrames[lastFrameIndexAtOrBefore(sortedFrames, wallSeconds)];
    const previousRun = runs.at(-1);
    if (previousRun?.filePath === filePath) previousRun.outputFrameCount += 1;
    else runs.push({ filePath, outputFrameCount: 1 });
  }
  const quoted = (/** @type {string} */ filePath) => `'${filePath.replaceAll("'", "'\\''")}'`;
  const lines = runs.flatMap((run) => [`file ${quoted(run.filePath)}`, `duration ${(run.outputFrameCount / OUTPUT_FRAMES_PER_SECOND).toFixed(6)}`]);
  // The concat demuxer ignores the last entry's duration unless the file is listed again.
  const lastRun = runs.at(-1);
  if (lastRun) lines.push(`file ${quoted(lastRun.filePath)}`);
  return { listText: `${lines.join("\n")}\n`, outputFrameCount };
}

/**
 * Caption marks → spans on the video clock (marks hidden inside cuts disappear).
 * @param {Timeline} timeline
 * @returns {CaptionSpan[]}
 */
export function captionSpansOnVideoClock(timeline) {
  const totalVideoSeconds = timeline.totalVideoSeconds();
  /** @type {CaptionSpan[]} */
  const spans = [];
  timeline.captions.forEach((mark, index) => {
    if (mark.captionText === null) return;
    const nextMark = timeline.captions[index + 1];
    const startVideoSeconds = timeline.videoSecondsAt(mark.wallSeconds);
    const endVideoSeconds = nextMark ? timeline.videoSecondsAt(nextMark.wallSeconds) : totalVideoSeconds;
    if (endVideoSeconds - startVideoSeconds < MINIMUM_CAPTION_SECONDS) return;
    spans.push({ captionText: mark.captionText, captionNumber: mark.captionNumber, startVideoSeconds, endVideoSeconds });
  });
  return spans;
}

/** @param {string} fileName */
function fontAsDataUrl(fileName) {
  return `data:font/woff2;base64,${readFileSync(path.join(FONTS_DIRECTORY, fileName)).toString("base64")}`;
}

/** @param {string} text */
function escapeHtml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/**
 * One transparent 1920×1080 PNG per caption span, styled after DESIGN.md v2 (dark band bar,
 * gold chapter-number tile like the logo tile, Overpass and Overpass Mono, no shadow).
 * @param {import("playwright").Browser} browser
 * @param {CaptionSpan[]} spans
 * @param {string} outputDirectory
 * @param {{width: number, height: number}} frameSize
 */
export async function renderCaptionImages(browser, spans, outputDirectory, frameSize) {
  const context = await browser.newContext({ viewport: frameSize, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const fontFaces = `
    @font-face { font-family: "Overpass"; font-weight: 800; src: url("${fontAsDataUrl("Overpass-ExtraBold.woff2")}") format("woff2"); }
    @font-face { font-family: "Overpass Mono"; font-weight: 600; src: url("${fontAsDataUrl("OverpassMono-SemiBold.woff2")}") format("woff2"); }`;
  /** @type {string[]} */
  const imagePaths = [];
  try {
    for (const [index, span] of spans.entries()) {
      const numberBadge = span.captionNumber === null ? "" : `<span class="number">${String(span.captionNumber).padStart(2, "0")}</span>`;
      await page.setContent(`<!DOCTYPE html><html><head><style>${fontFaces}
        html, body { margin: 0; background: transparent; }
        .bar { position: absolute; left: 50%; bottom: 44px; transform: translateX(-50%); display: flex; align-items: center; gap: 18px;
          padding: 14px 32px 14px ${span.captionNumber === null ? 32 : 14}px; border-radius: 8px; white-space: nowrap;
          background: rgba(22, 24, 26, 0.96); border: 2px solid #3D4440; color: #FFFFFF; font: 800 34px/1.1 "Overpass", sans-serif; }
        .bar > span:last-child { padding-top: 4px; }
        .number { display: inline-flex; align-items: center; justify-content: center; width: 50px; height: 50px; padding-top: 3px; box-sizing: border-box;
          border-radius: 6px; background: #F4C20D; color: #111311; font: 600 26px/1 "Overpass Mono", monospace; }
      </style></head><body><div class="bar">${numberBadge}<span>${escapeHtml(span.captionText)}</span></div></body></html>`);
      // A caption without a number badge uses no mono text, so load both faces explicitly.
      await page.evaluate(() => Promise.all([document.fonts.load('800 34px "Overpass"'), document.fonts.load('600 26px "Overpass Mono"')]));
      const fontIsLoaded = await page.evaluate(() => document.fonts.check('800 34px "Overpass"') && document.fonts.check('600 26px "Overpass Mono"'));
      if (!fontIsLoaded) throw new Error("Overpass did not load for the caption images.");
      const imagePath = path.join(outputDirectory, `caption-${String(index).padStart(2, "0")}.png`);
      await page.screenshot({ path: imagePath, omitBackground: true });
      imagePaths.push(imagePath);
    }
  } finally {
    await context.close();
  }
  return imagePaths;
}

/** @param {string[]} commandArguments */
function runFfmpeg(commandArguments) {
  const result = spawnSync(FFMPEG_EXECUTABLE, ["-hide_banner", "-loglevel", "error", "-y", ...commandArguments], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw new Error(`Could not run ${FFMPEG_EXECUTABLE}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`ffmpeg failed (exit ${result.status}):\n${result.stderr}`);
}

/**
 * @param {{frameListPath: string, baseVideoPath: string, frameSize: {width: number, height: number}}} options
 */
export function encodeBaseVideo({ frameListPath, baseVideoPath, frameSize }) {
  runFfmpeg([
    "-f", "concat", "-safe", "0", "-i", frameListPath,
    "-vf", // Screencast JPEGs are full-range BT.601; video players and editors expect limited-range BT.709.
    `scale=${frameSize.width}:${frameSize.height}:flags=lanczos:in_range=pc:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,setsar=1,fps=${OUTPUT_FRAMES_PER_SECOND},format=yuv420p`,
    "-c:v", "libx264", "-preset", "fast", "-crf", "6", ...VIDEO_COLOUR_TAGS, "-an", baseVideoPath,
  ]);
}

/**
 * @param {{baseVideoPath: string, captionImagePaths: string[], captionSpans: CaptionSpan[], outputVideoPath: string}} options
 */
export function encodeFinalVideo({ baseVideoPath, captionImagePaths, captionSpans, outputVideoPath }) {
  const inputArguments = ["-i", baseVideoPath];
  /** @type {string[]} */
  const filters = [];
  let previousLabel = "0:v";
  captionSpans.forEach((span, index) => {
    const inputIndex = index + 1;
    const spanSeconds = span.endVideoSeconds - span.startVideoSeconds;
    inputArguments.push("-loop", "1", "-framerate", String(OUTPUT_FRAMES_PER_SECOND), "-t", spanSeconds.toFixed(3), "-i", captionImagePaths[index]);
    filters.push(
      `[${inputIndex}:v]format=rgba,fade=t=in:st=0:d=${CAPTION_FADE_SECONDS}:alpha=1,fade=t=out:st=${(spanSeconds - CAPTION_FADE_SECONDS).toFixed(3)}:d=${CAPTION_FADE_SECONDS}:alpha=1,setpts=PTS-STARTPTS+${span.startVideoSeconds.toFixed(3)}/TB[caption${index}]`,
      `[${previousLabel}][caption${index}]overlay=eof_action=pass:format=auto[layer${index}]`,
    );
    previousLabel = `layer${index}`;
  });
  filters.push(`[${previousLabel}]format=yuv420p[video]`);
  runFfmpeg([
    ...inputArguments,
    "-filter_complex", filters.join(";"),
    "-map", "[video]", "-r", String(OUTPUT_FRAMES_PER_SECOND),
    "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", ...VIDEO_COLOUR_TAGS, "-movflags", "+faststart", "-an", outputVideoPath,
  ]);
}

/** @param {string} videoPath */
export function probeDurationSeconds(videoPath) {
  const result = spawnSync(FFPROBE_EXECUTABLE, ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", videoPath], { encoding: "utf8" });
  const durationSeconds = Number(result.stdout.trim());
  if (result.status !== 0 || !Number.isFinite(durationSeconds)) throw new Error(`ffprobe could not read the duration of ${videoPath}: ${result.stderr}`);
  return durationSeconds;
}

/** @param {number} seconds */
export function formatMinutesSeconds(seconds) {
  const wholeSeconds = Math.floor(seconds);
  return `${String(Math.floor(wholeSeconds / 60)).padStart(1, "0")}:${String(wholeSeconds % 60).padStart(2, "0")}`;
}

/**
 * @param {{timeline: Timeline, beatCaptions: Map<string, string>, totalVideoSeconds: number, environmentName: string, cueSheetPath: string}} options
 */
export function writeCueSheet({ timeline, beatCaptions, totalVideoSeconds, environmentName, cueSheetPath }) {
  const rows = timeline.beats.map((beat) => {
    const startVideoSeconds = timeline.videoSecondsAt(beat.wallSeconds);
    return `| ${formatMinutesSeconds(startVideoSeconds)} | ${beatCaptions.get(beat.beatId) ?? ""} | ${beat.narration} |`;
  });
  const text = [
    "# TenderLens demo video: cue sheet",
    "",
    `Recorded on ${environmentName}. Video length ${formatMinutesSeconds(totalVideoSeconds)} (${totalVideoSeconds.toFixed(1)} s), 1920×1080, 30 fps, no audio.`,
    "",
    "Start each line at its time, in your own voice. Each beat is held about as long as the line takes at a calm pace (2.5 words a second), so there is a little room at the end of each one. Chapter cards hold at least 1.5 s: read the title or leave them silent.",
    "In iMovie: drop tenderlens-demo.mp4 on the timeline, put the playhead on a start time, then record the voiceover line by line (Window → Record Voiceover).",
    "",
    "| Start | On-screen caption | Say |",
    "| --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
  writeFileSync(cueSheetPath, text);
}
