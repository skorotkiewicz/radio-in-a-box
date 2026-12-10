"use strict";

// One audio element and one connection. The native player is left alone if
// the browser cannot unlock Web Audio or create the canvas.
globalThis.radioSignal = (() => {
  const canvas = document.querySelector("#signal-scope");
  const caption = document.querySelector("#signal-caption");
  const ctx = canvas?.getContext("2d");
  const AudioContext = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!ctx || !caption || !AudioContext) return;

  const panel = document.querySelector("#signal-panel");
  const fullscreen = document.querySelector("#signal-fullscreen");
  const fullscreenMessage = document.querySelector("#signal-message");
  const canFullscreen = document.fullscreenEnabled && panel?.requestFullscreen && document.exitFullscreen && fullscreen;

  function syncFullscreen() {
    if (!canFullscreen) return;
    const expanded = document.fullscreenElement === panel;
    fullscreen.hidden = canvas.hidden && !expanded;
    const label = expanded ? "Exit fullscreen" : "Fullscreen audio monitor";
    fullscreen.setAttribute("aria-label", label);
    fullscreen.title = label;
  }

  if (canFullscreen) {
    document.addEventListener("fullscreenchange", syncFullscreen);
    fullscreen.addEventListener("click", async () => {
      fullscreenMessage.textContent = "";
      try {
        if (document.fullscreenElement === panel) await document.exitFullscreen();
        else await panel.requestFullscreen();
      } catch {
        fullscreenMessage.textContent = "Couldn’t change fullscreen mode.";
      }
    });
  }

  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const bands = 40;
  const lowHz = 50;
  const highHz = 11000;
  const theme = getComputedStyle(canvas);
  const trace = theme.getPropertyValue("--trace").trim();
  const grid = theme.getPropertyValue("--grid").trim();
  let context, analyser, source, preparing, media, wave, freq, frame, lastFrame;
  let active = false;

  function hide() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    canvas.hidden = true;
    syncFullscreen();
    caption.textContent = "Waiting for audio";
  }

  function show() {
    if (frame !== undefined || !analyser || !active || motion.matches || document.hidden || context.state !== "running") return;
    lastFrame = -Infinity;
    canvas.hidden = false;
    syncFullscreen();
    caption.textContent = "Waveform and spectrum";
    frame = requestAnimationFrame(draw);
  }

  function sync() {
    if (!active || motion.matches || document.hidden || context?.state !== "running") hide();
    else show();
  }

  function draw(now) {
    frame = requestAnimationFrame(draw);
    if (now - lastFrame < 1000 / 30 - 2) return;
    lastFrame = now;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(width * dpr)) canvas.width = Math.round(width * dpr);
    if (canvas.height !== Math.round(height * dpr)) canvas.height = Math.round(height * dpr);
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    analyser.getByteFrequencyData(freq);
    analyser.getFloatTimeDomainData(wave);

    const margin = Math.min(16, width * .09);
    const room = width - 2 * margin;
    const bottom = height * .88;
    const hzPerBin = context.sampleRate / analyser.fftSize;
    const bandWidth = room / bands;
    ctx.fillStyle = trace;
    for (let b = 0; b < bands; b++) {
      const first = Math.max(1, Math.floor(lowHz * (highHz / lowHz) ** (b / bands) / hzPerBin));
      const end = Math.min(freq.length, Math.max(first + 1, Math.ceil(lowHz * (highHz / lowHz) ** ((b + 1) / bands) / hzPerBin)));
      let peak = 0;
      for (let i = first; i < end; i++) peak = Math.max(peak, freq[i]);
      const size = peak / 255 * height * .28;
      if (size > .35) ctx.fillRect(margin + b * bandWidth, bottom - size, Math.max(1, bandWidth * .66), size);
    }

    const center = height * .36;
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 4]);
    ctx.beginPath();
    ctx.moveTo(margin, center); ctx.lineTo(width - margin, center);
    ctx.moveTo(margin, bottom); ctx.lineTo(width - margin, bottom);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.strokeStyle = trace;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    const count = Math.min(360, Math.max(2, Math.floor(room)));
    for (let i = 0; i < count; i++) {
      const frac = i / (count - 1);
      const x = margin + frac * room;
      const y = center - Math.max(-1, Math.min(1, wave[Math.floor(frac * (wave.length - 1))] * 1.5)) * height * .21;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  function prepare(audio) {
    if (preparing || motion.matches) return;
    media = audio;
    preparing = true;
    // Run from the Listen live gesture, without holding up audio.play(). Avoid
    // rerouting the media until the context is known to be running.
    void (async () => {
      try {
        if (!context) {
          context = new AudioContext();
          context.addEventListener("statechange", sync);
        }
        if (context.state !== "running") await context.resume();
        if (context.state !== "running") return;
        if (!source) {
          const node = context.createAnalyser();
          node.fftSize = 4096;
          node.minDecibels = -78;
          node.maxDecibels = -22;
          node.smoothingTimeConstant = .72;
          const nextWave = new Float32Array(node.fftSize);
          const nextFreq = new Uint8Array(node.frequencyBinCount);
          node.connect(context.destination);
          try {
            source = context.createMediaElementSource(audio);
          } catch (error) {
            node.disconnect();
            throw error;
          }
          source.connect(node);
          analyser = node;
          wave = nextWave;
          freq = nextFreq;
        }
        sync();
      } catch {
        hide();
      } finally {
        preparing = false;
      }
    })();
  }

  document.addEventListener("visibilitychange", sync);
  motion.addEventListener?.("change", () => {
    if (active && media && !motion.matches) prepare(media);
    sync();
  });
  return {
    prepare,
    start() { active = true; sync(); },
    stop() { active = false; hide(); },
  };
})();
