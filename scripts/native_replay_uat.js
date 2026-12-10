// Runs only in the replay-uat build. Exercises the real replay path:
// seed clip -> invoke replay_pcm -> decode -> AudioBufferSourceNode.start(offset).
(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const timings = [];
  let offsetOk = true;
  let expectedOffset = 0.1;
  let clicked = 0;
  try {
    const seeded = await invoke("uat_seed_clip");
    const id = seeded.id;
    expectedOffset = seeded.offset;
    const audio = new AudioContext();
    await audio.resume();
    const original = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when, offset) {
      original.call(this, when, offset);
      timings.push(performance.now() - clicked);
      offsetOk = offsetOk && Math.abs(offset - expectedOffset) < 0.02;
    };
    for (let i = 0; i < 10; i++) {
      clicked = performance.now();
      const raw = await invoke("replay_pcm", { id });
      const samples = new Int16Array(raw);
      const buffer = audio.createBuffer(1, samples.length, 16000);
      const chan = buffer.getChannelData(0);
      for (let j = 0; j < samples.length; j++) chan[j] = samples[j] / 32768;
      const node = audio.createBufferSource();
      node.buffer = buffer;
      node.connect(audio.destination);
      node.start(audio.currentTime, expectedOffset);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  } catch (e) {
    offsetOk = false;
    console.error("UAT error", e);
  }
  await invoke("finish_replay_uat", { timings, offsetOk });
})();
