# Narrative Engine Community

**Developer preview.** A local pipeline for silent VRM scenes: import normalized PoseLab motion JSON, write a script in Script Studio, preview it, and render an MP4 with SRT/VTT captions. Episodes are frame-addressed JSON recipes; the renderer uses Three.js, `@pixiv/three-vrm`, and Remotion.

This export contains source, synthetic test fixtures, and one open-license font. It contains **no personal avatar, motion pack, story, pilot, social post, render, or asset lock**. You are responsible for confirming the rights to use each VRM and motion clip you supply. Local imports and renders are ignored by Git.

## Requirements

- Node.js 22 or newer and npm.
- A local Chromium-based browser for preview and rendering. The tools use `/usr/bin/chromium` when that file is executable (the usual Omarchy and Arch path). Otherwise they try `chromium-browser`, `google-chrome-stable`, and `google-chrome` in `/usr/bin` and then on `PATH`. Set `NARRATIVE_BROWSER` to an absolute executable path to override the search. Set `NARRATIVE_GL` to change the graphics backend (`angle` by default; `swiftshader` is a software fallback when the GPU backend will not start). The automated tests do not launch a browser.
- A structurally valid, embedded-texture humanoid VRM 0 or VRM 1 file with standard mouth presets (`a/i/u/e/o` for VRM 0, `aa/ih/ou/ee/oh` for VRM 1). The GUI needs these for text-driven mouth cues. Import preflight is not a full visual compatibility check.
- Two PoseLab **normalized animation JSON** clips: one gesture and one idle. The importer does not accept FBX, raw Mixamo tracks, or a complete `.pose` project. Use clips and models with appropriate rights.

## First run

```bash
npm ci
npm test
npm run test:gui
npm run setup -- \
  --vrm /path/to/your-avatar.vrm \
  --wave /path/to/your-wave-animation.json \
  --idle /path/to/your-idle-animation.json \
  --source-vrm 0
npm run gui
```

Open <http://127.0.0.1:18994/>. The setup command validates and imports the avatar and motion files, then writes a generic first take under `out/setup/`. `--source-vrm` describes the **motion clip's original normalized playback convention**, not the VRM version of the avatar being imported. PoseLab's older bank JSON does not record that convention; choose `0` or `1` based on how the source clip was authored. See [PoseLab input](docs/POSELAB.md).

Script Studio uses the imported gesture once, then loops PoseLab's Neutral Idle (the calm clip vendored from PoseLab Studio). `idleClip: "imported"` loops the idle file passed to setup instead. It offers camera cuts, medium/close views, a word-cued directed take, and 2–8 section storyboards. Close-ups automatically lag the head and, on subtle or lively takes, lift Neutral Idle fringe clear of the eyes. Save a local draft, preview, or render a silent MP4 with captions. Optional reactivity can look toward the camera, accent script beats with asymmetric groove nods, tighten mouth shapes, and keep a soft breath, resting mouth, and blink cadence on the hold after a line without replacing the PoseLab clip. Lively pointing, a custom `Surprised` shape, and bone look-at eyes are applied when you preview or render. Optional music blocks add half-time nods, blinks, breath, and a section mood for cuts with no dialogue. They do not decode audio at render time. See [Script Studio](docs/SCRIPT-STUDIO.md) and [Reactive motion](docs/REACTIVE-MOTION.md).

Render the generated first take directly from the CLI:

```bash
npm run render -- --episode out/setup/first-take.json --out out/first-take.mp4 --verify-frames
npm run subtitles -- out/setup/first-take.json out/first-take-captions
```

The `subtitles` command writes `out/first-take-captions.srt` and `.vtt`. `npm run evaluate -- out/setup/first-take.json 0` prints the deterministic state at frame 0. To reuse or modify a take, edit a copy of the generated episode JSON, then pass it to `npm run render -- --episode ... --out ...`. `npm run studio` opens Remotion Studio after setup and reports a missing avatar lock or first take before Remotion starts. Repeating the same render command verifies and reuses a matching saved artifact; `--force` renders again. An interrupted render leaves `*.render.lock` beside the output. The next run keeps that lock when the recorded process is still alive, and removes it when that process is gone.

## Local files and limits

`assets.lock.json` and `public/assets/` hold your imported VRM locally. `out/setup/` holds the imported sequences, provenance, and first take. `out/studio/` holds drafts, episodes, output, receipts, and logs. These paths are ignored by Git; do not force-add them when sharing a fork. The original VRM and motion sources are not altered.

The current GUI uses one configured avatar and two configured clips; it does not yet upload arbitrary assets from the page or browse the whole PoseLab bank. Frame-based camera motion, seeded handheld motion, depth blur, captions, approximate spelling-based vowel animation, and optional frame-deterministic reactive motion are implemented. Optional musical life (offline beats, groove nods, blinks, breath, section mood, a resting mouth) is also implemented when those episode fields are present. Optional camera follow, a fixed-window spring replay, a `night-roof` backdrop, and kick-pulsed practicals are the same kind of opt-in. Voice playback, runtime music decoding, precise speech alignment, recorded ARKit or PoseLab Face AR takes, full PoseLab Director import, root motion, independent actor placement, unbounded spring history, scenery beyond that backdrop, and hosted rendering are outside this preview. Arbitrary rigs, especially VRM 1, still need visual acceptance. This is a local authoring tool, not a hardened public upload service.

## License and CI

Project source is [MIT licensed](LICENSE). [Third-party notices](THIRD_PARTY_NOTICES.md) cover the bundled font, PoseLab mapping attribution, and dependencies. **Remotion has separate terms**, including conditions for some commercial uses; read [Remotion's current license](https://www.remotion.dev/license) for your use. The GitHub Actions workflow runs `npm ci`, core tests, and GUI server tests without local assets or a browser. It does not claim a successful video render on its runner.
