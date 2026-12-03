// Plays a video (muted, off to the side) and samples every key on each frame
// the browser shows. Uses requestVideoFrameCallback, which gives each
// frame's exact time in the video; without it, steps through by seeking.

import { sampleFrame, SAMPLE_BYTES, type KeyLayout } from './keyboard';

/** Width the frames are drawn at for reading: plenty for 88 keys, cheap to read. */
export const READ_WIDTH = 960;

export interface ReadResult {
  samples: Uint8Array;
  times: number[];
}

export function frameCanvas(video: HTMLVideoElement, width = READ_WIDTH) {
  const w = Math.min(width, video.videoWidth || width);
  const h = Math.round((w * (video.videoHeight || 9)) / (video.videoWidth || 16));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  return {
    canvas,
    grab() {
      ctx.drawImage(video, 0, 0, w, h);
      return ctx.getImageData(0, 0, w, h);
    },
  };
}

/** Jump to `t` seconds and wait for the picture there (gives up after 5 s rather than hang). */
export function seekTo(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - t) < 1e-3 && video.readyState >= 2) return resolve();
    const done = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', done);
      resolve();
    };
    const timer = setTimeout(done, 5000);
    video.addEventListener('seeked', done);
    video.currentTime = t;
  });
}

type VideoWithFrames = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

/**
 * Read from `start` to `end` (seconds). `onProgress` gets 0–1. Stops early
 * when `signal` aborts; the video pausing by itself (the app went to the
 * background) calls `onStall` and waits for play to resume.
 */
export async function readVideo(
  video: HTMLVideoElement,
  layout: KeyLayout,
  start: number,
  end: number,
  opts: { onProgress: (f: number) => void; onStall: (stalled: boolean) => void; signal: AbortSignal; rate?: number },
): Promise<ReadResult> {
  const v = video as VideoWithFrames;
  const { grab } = frameCanvas(video);
  const bytesPerFrame = layout.keys.length * SAMPLE_BYTES;
  let buf = new Uint8Array(bytesPerFrame * 2048);
  const times: number[] = [];
  const take = (t: number) => {
    if (t < start - 1e-3 || t > end + 1e-3 || (times.length && t <= times[times.length - 1] + 1e-4)) return;
    if ((times.length + 1) * bytesPerFrame > buf.length) {
      const bigger = new Uint8Array(buf.length * 2);
      bigger.set(buf);
      buf = bigger;
    }
    sampleFrame(grab(), layout, buf, times.length * bytesPerFrame);
    times.push(t);
    opts.onProgress(Math.min(1, (t - start) / Math.max(0.001, end - start)));
  };

  video.muted = true;
  video.pause();
  await seekTo(video, start);

  if (v.requestVideoFrameCallback) {
    await new Promise<void>((resolve, reject) => {
      let id = 0;
      let finished = false;
      let wantPlaying = true;
      const finish = () => {
        if (finished) return;
        finished = true;
        wantPlaying = false;
        v.cancelVideoFrameCallback?.(id);
        video.pause();
        video.removeEventListener('ended', finish);
        video.removeEventListener('pause', onPause);
        video.removeEventListener('play', onPlay);
        opts.signal.removeEventListener('abort', finish);
        resolve();
      };
      const onFrame = (_now: number, meta: { mediaTime: number }) => {
        if (finished) return;
        take(meta.mediaTime);
        if (meta.mediaTime >= end) return finish();
        id = v.requestVideoFrameCallback!(onFrame);
      };
      const onPause = () => {
        if (wantPlaying && !finished && !video.ended) opts.onStall(true);
      };
      const onPlay = () => opts.onStall(false);
      video.addEventListener('ended', finish);
      video.addEventListener('pause', onPause);
      video.addEventListener('play', onPlay);
      opts.signal.addEventListener('abort', finish);
      // The first frame at `start` is already showing.
      take(video.currentTime);
      id = v.requestVideoFrameCallback!(onFrame);
      video.playbackRate = opts.rate ?? 2;
      video.play().catch(reject);
    });
  } else {
    // Older browsers: step through at 30 frames a second by seeking.
    for (let t = start; t <= end && !opts.signal.aborted; t += 1 / 30) {
      await seekTo(video, t);
      take(video.currentTime);
    }
  }
  return { samples: buf.subarray(0, times.length * bytesPerFrame), times };
}
