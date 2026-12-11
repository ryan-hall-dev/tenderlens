// @ts-check
// Records the TenderLens demo video, ready for a voiceover: 1920×1080, 30 fps, H.264, no audio.
//
// Usage: npm run record:video [-- --environment production]
//   Default environment: staging. Each run makes real model calls (a few cents).
//
// Output (dist/video/, gitignored):
//   tenderlens-demo.mp4  the video: opening cards, then the app with a cursor, highlight rings,
//                        zooms and numbered captions; waits (price check, draft, conformance)
//                        are cut out
//   cue-sheet.md         when to say each narration line, with the on-screen caption
//   run-figures.json     the figures the run showed, compared with the numbers in the script
//
// How: a fresh headless Chromium context (no "always allow" choices); the DevTools screencast
// films the page in focus as near-lossless JPEG frames; the timeline marks beats, captions and
// cuts; ffmpeg resamples to a constant 30 fps and overlays the captions. Each beat is held for
// its narration line (words / 2.5 per second + 0.6 s). See scripts/demo-video/.

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { loadEnvironmentConfiguration, REPOSITORY_ROOT } from "./build-env.mjs";
import { cueSheetCaptions } from "./demo-video/beat-script.mjs";
import { recordDemo } from "./demo-video/demo-flow.mjs";
import { installOverlaysInEveryPage } from "./demo-video/page-direction.mjs";
import { ScreencastRecorder } from "./demo-video/screencast-recorder.mjs";
import { Stage } from "./demo-video/stage.mjs";
import { Timeline } from "./demo-video/timeline.mjs";
import {
  buildConstantRateFrameList,
  captionSpansOnVideoClock,
  encodeBaseVideo,
  encodeFinalVideo,
  formatMinutesSeconds,
  probeDurationSeconds,
  renderCaptionImages,
  writeCueSheet,
} from "./demo-video/video-assembler.mjs";

const RECORDABLE_ENVIRONMENT_NAMES = ["staging", "production"];
const DEFAULT_ENVIRONMENT_NAME = "staging";
const USAGE = `Usage: node scripts/record-demo-video.mjs [--environment ${RECORDABLE_ENVIRONMENT_NAMES.join("|")}]`;
const VIDEO_FRAME_SIZE = { width: 1920, height: 1080 };
const TARGET_MAXIMUM_VIDEO_SECONDS = 115;
const OUTPUT_DIRECTORY = path.join(REPOSITORY_ROOT, "dist", "video");
const WORK_DIRECTORY = path.join(OUTPUT_DIRECTORY, "work");
const FRAMES_DIRECTORY = path.join(WORK_DIRECTORY, "frames");

/** @param {string[]} commandLineArguments */
function parseCommandLine(commandLineArguments) {
  let environmentName = DEFAULT_ENVIRONMENT_NAME;
  for (let index = 0; index < commandLineArguments.length; index += 1) {
    const commandLineArgument = commandLineArguments[index];
    if (commandLineArgument === "--environment") {
      environmentName = commandLineArguments[index + 1] ?? "";
      index += 1;
    } else if (commandLineArgument.startsWith("--environment=")) {
      environmentName = commandLineArgument.slice("--environment=".length);
    } else {
      throw new Error(`Unknown argument ${JSON.stringify(commandLineArgument)}.\n${USAGE}`);
    }
  }
  if (!RECORDABLE_ENVIRONMENT_NAMES.includes(environmentName)) throw new Error(`Cannot record on ${JSON.stringify(environmentName)}.\n${USAGE}`);
  return { environmentName };
}

/**
 * Films the demo; returns the timeline, the frames and the figures seen.
 * @param {{siteOrigin: string, checkRecordPath: string}} options
 */
async function filmDemo({ siteOrigin, checkRecordPath }) {
  // Lets the opening page (file://) load its fonts from the repository's sites folder.
  const browser = await chromium.launch({ args: ["--allow-file-access-from-files"] });
  const timeline = new Timeline();
  const recorder = new ScreencastRecorder(FRAMES_DIRECTORY);
  try {
    const context = await browser.newContext({ viewport: VIDEO_FRAME_SIZE, deviceScaleFactor: 1, bypassCSP: true, acceptDownloads: true, colorScheme: "light" });
    await installOverlaysInEveryPage(context);
    const stage = new Stage(timeline, recorder, VIDEO_FRAME_SIZE);
    const figures = await recordDemo({ stage, context, siteOrigin, checkRecordPath });
    if (timeline.isKeeping) timeline.cut();
    await recorder.stop();
    return { browser, timeline, frames: recorder.frames, figures };
  } catch (error) {
    await recorder.stop();
    await browser.close();
    throw error;
  }
}

async function main() {
  const { environmentName } = parseCommandLine(process.argv.slice(2));
  const { settings } = await loadEnvironmentConfiguration(environmentName);
  const siteOrigin = settings.siteOrigins.tenderlens;
  rmSync(WORK_DIRECTORY, { recursive: true, force: true });
  mkdirSync(FRAMES_DIRECTORY, { recursive: true });
  const checkRecordPath = path.join(WORK_DIRECTORY, "check-record.json");

  console.log(`Recording the TenderLens demo on ${environmentName} (${siteOrigin}). This takes about 3 minutes.`);
  const { browser, timeline, frames, figures } = await filmDemo({ siteOrigin, checkRecordPath });
  try {
    const runFiguresPath = path.join(OUTPUT_DIRECTORY, "run-figures.json");
    writeFileSync(runFiguresPath, `${JSON.stringify({ environmentName, siteOrigin, ...figures }, null, 2)}\n`);

    console.log(`Filmed ${frames.length} frames. Assembling the video…`);
    const frameListPath = path.join(WORK_DIRECTORY, "frames.txt");
    writeFileSync(frameListPath, buildConstantRateFrameList(timeline, frames).listText);
    const baseVideoPath = path.join(WORK_DIRECTORY, "base.mp4");
    encodeBaseVideo({ frameListPath, baseVideoPath, frameSize: VIDEO_FRAME_SIZE });
    const captionSpans = captionSpansOnVideoClock(timeline);
    const captionImagePaths = await renderCaptionImages(browser, captionSpans, WORK_DIRECTORY, VIDEO_FRAME_SIZE);
    const outputVideoPath = path.join(OUTPUT_DIRECTORY, "tenderlens-demo.mp4");
    encodeFinalVideo({ baseVideoPath, captionImagePaths, captionSpans, outputVideoPath });
    const totalVideoSeconds = probeDurationSeconds(outputVideoPath);
    const cueSheetPath = path.join(OUTPUT_DIRECTORY, "cue-sheet.md");
    writeCueSheet({ timeline, beatCaptions: cueSheetCaptions(), totalVideoSeconds, environmentName, cueSheetPath });
    // The frames are only an intermediate (hundreds of MB); the video is the result.
    rmSync(FRAMES_DIRECTORY, { recursive: true, force: true });
    rmSync(baseVideoPath, { force: true });

    console.log("\nBeat start times:");
    for (const beat of timeline.beats) console.log(`  ${formatMinutesSeconds(timeline.videoSecondsAt(beat.wallSeconds))}  ${beat.beatId}`);
    const mismatches = figures.comparisonWithScript.filter((comparison) => !comparison.matches);
    if (mismatches.length > 0) {
      console.warn("\nWARNING: figures on screen differ from the narration in docs/submission/video-script.md:");
      for (const mismatch of mismatches) console.warn(`  ${mismatch.figure}: script says ${mismatch.inTheScript}, screen shows ${mismatch.onScreen}`);
    } else {
      console.log("\nEvery figure in the narration matches the screen.");
    }
    console.log(`\nVideo: ${outputVideoPath}\nCue sheet: ${cueSheetPath}\nFigures: ${runFiguresPath}`);
    console.log(`Duration: ${formatMinutesSeconds(totalVideoSeconds)} (${totalVideoSeconds.toFixed(2)} s)`);
    if (totalVideoSeconds > TARGET_MAXIMUM_VIDEO_SECONDS) console.warn(`WARNING: longer than the ${formatMinutesSeconds(TARGET_MAXIMUM_VIDEO_SECONDS)} target.`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(`\nThe demo video was not made: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
