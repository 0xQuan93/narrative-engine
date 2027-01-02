import test from 'node:test';
import assert from 'node:assert/strict';
import { createScriptEpisode, DEFAULT_SCRIPT_SETTINGS, validateScriptSettings, CLOSE_UP_FOLLOW, CLOSE_UP_ROLL, CLOSE_UP_LIFT_DEGREES, CLOSE_UP_PITCH_DEGREES } from '../src/script-project.mjs';
import { compileEpisode, evaluateLoopingPose, evaluateEpisodeAtFrame } from '../src/episode.mjs';
import { neutralIdleSequence } from '../src/neutral-idle.mjs';
import { eulerYXZ } from '../src/reactive-motion.mjs';

const imported = (settings) => ({...settings, idleClip: 'imported'});

export function studioFixture() {
  const camera = { position: [0, 1, 3], target: [0, 1, 0], fov: 30 };
  const wave = { duration: 4.3, keyframes: [{ time: 0, pose: { hips: { position: [0, 0, 0] } }, easing: 'linear' }, { time: 4.3, pose: { hips: { position: [0.43, 0, 0] } }, easing: 'linear' }] };
  const idle = { duration: 2, keyframes: [{ time: 0, pose: { hips: { position: [0, 0, 0] } }, easing: 'linear' }, { time: 2, pose: { hips: { position: [0, 0.2, 0] } }, easing: 'linear' }] };
  const baseEpisode = { schema: 'narrative-episode/0.1', fps: 30, durationFrames: 360, actors: [{ id: 'performer', assetId: 'sample-vrm' }], shots: [0, 1, 2].map((i) => ({ id: `shot-${i}`, startFrame: i * 120, durationFrames: 120, camera, performances: [{ actorId: 'performer', sequence: idle }] })) };
  return { baseEpisode, wave, idle };
}
test('script recipe preserves source cadence and continuous idle across camera cuts', () => {
  const fixture = studioFixture(); const before = JSON.stringify(fixture);
  const episode = createScriptEpisode({ ...fixture, settings: imported({ ...DEFAULT_SCRIPT_SETTINGS, text: 'A short original line.' }) });
  assert.equal(episode.durationFrames, 360);
  assert.equal(episode.dialogue.actorId, 'performer');
  const evaluate = compileEpisode(episode);
  assert.ok(Math.abs(evaluate(60).actors[0].pose.hips.position[0] - 0.2) < 1e-6);
  assert.ok(Math.abs(evaluate(150).actors[0].pose.hips.position[1] - 0.07) < 1e-6);
  assert.deepEqual(evaluate(300), evaluate(300));
  assert.equal(JSON.stringify(fixture), before);
});
test('idle and camera presets are explicit; unsupported or excessive settings fail', () => {
  const fixture = studioFixture();
  const episode = createScriptEpisode({ ...fixture, settings: imported({ ...DEFAULT_SCRIPT_SETTINGS, text: 'Hello.', motion: 'idle', camera: 'close' }) });
  assert.equal(episode.shots.length, 1);
  assert.ok(Math.abs(compileEpisode(episode)(30).actors[0].pose.hips.position[1] - 0.1) < 1e-6);
  assert.throws(() => validateScriptSettings({ ...DEFAULT_SCRIPT_SETTINGS, arbitraryPath: '/tmp/x' }));
  assert.throws(() => createScriptEpisode({ ...fixture, settings: { ...DEFAULT_SCRIPT_SETTINGS, text: 'word '.repeat(200), wordsPerMinute: 80 } }), /90|long|limit/i);
});
test('short social take keeps three camera beats and holds its final caption', () => {
  const fixture = studioFixture();
  const episode = createScriptEpisode({ ...fixture, settings: { ...DEFAULT_SCRIPT_SETTINGS, text: 'GM. We shipped.' },
    minimumSeconds: 8, holdFinalCaption: true });
  assert.equal(episode.durationFrames, 240);
  assert.equal(episode.shots.length, 3);
  assert.equal(episode.shots[0].startFrame, 0);
  assert.equal(episode.shots.at(-1).startFrame, Math.floor(240 * 0.7));
  assert.equal(episode.dialogue.captions.at(-1).endFrame, 240);
  assert.equal(compileEpisode(episode)(239).shotId, episode.shots.at(-1).id);
  assert.throws(() => createScriptEpisode({ ...fixture, settings: DEFAULT_SCRIPT_SETTINGS, minimumSeconds: 0 }), /minimumSeconds/);
});
test('directed take anchors a delayed push to the selected word with focus and PoseLab motion', () => {
  const fixture = studioFixture();
  const settings = imported({ ...DEFAULT_SCRIPT_SETTINGS, text: 'one '.repeat(30).trim(), motion: 'idle', camera: 'directed',
    format: 'portrait', revealWordIndex: 12 });
  const episode = createScriptEpisode({ ...fixture, settings });
  const words = episode.dialogue.captions.flatMap((caption) => caption.words);
  const camera = episode.shots[0].camera;
  const pushStart = words[12].endFrame + 6;
  const evaluate = compileEpisode(episode);
  assert.equal(episode.environment, 'depth-studio');
  assert.equal(episode.shots.length, 1);
  assert.equal(camera.motion.some((key) => key.frame === pushStart), true);
  assert.equal(camera.depthOfField.focusMotion.length, camera.motion.length);
  assert.ok(evaluate(pushStart + 14).camera.position[2] < evaluate(pushStart).camera.position[2]);
  assert.deepEqual(evaluate(pushStart + 14), evaluate(pushStart + 14));
  assert.ok(Math.abs(evaluate(30).actors[0].pose.hips.position[1] - 0.1) < 1e-6);
  assert.throws(() => createScriptEpisode({ ...fixture, settings: { ...settings, revealWordIndex: 29 } }), /earlier reveal word/);
  assert.throws(() => validateScriptSettings({ ...settings, revealWordIndex: -1 }), /Reveal cue/);
});
test('storyboard sections become editable shots without resetting bank motion', () => {
  const fixture = studioFixture();
  fixture.baseEpisode.shots = fixture.baseEpisode.shots.map((shot, index) => ({...shot,
    camera: {...shot.camera, position: [index, 1, 3], fov: [38, 30, 25][index]}}));
  const settings = imported({ ...DEFAULT_SCRIPT_SETTINGS, text: 'A first scene.\n\nA second scene.\n\nA final scene.',
    motion: 'idle', camera: 'storyboard', shotCameras: ['wide', 'close', 'medium'] });
  const episode = createScriptEpisode({ ...fixture, settings });
  const words = episode.dialogue.captions.flatMap((caption) => caption.words);
  assert.equal(episode.shots.length, 3);
  assert.deepEqual(episode.shots.map((shot) => shot.camera.fov), [38, 25, 30]);
  assert.deepEqual(episode.shots.map((shot) => shot.camera.position), [fixture.baseEpisode.shots[0].camera.position,
    fixture.baseEpisode.shots[2].camera.position, fixture.baseEpisode.shots[1].camera.position]);
  assert.equal(episode.shots[1].startFrame, words[3].startFrame);
  assert.equal(episode.shots[2].startFrame, words[6].startFrame);
  const evaluate = compileEpisode(episode);
  const boundary = episode.shots[1].startFrame;
  assert.equal(evaluate(boundary).shotId, episode.shots[1].id);
  assert.ok(evaluate(boundary).actors[0].pose.hips.position[1] >= evaluate(boundary - 1).actors[0].pose.hips.position[1]);
  assert.throws(() => createScriptEpisode({ ...fixture, settings: { ...settings, text: 'Only one section.' } }), /2–8/);
  assert.throws(() => validateScriptSettings({ ...settings, shotCameras: ['unknown'] }), /Shot cameras/);
});

test('idle wrap crossfades instead of seeking to the first frame', () => {
  const fixture = studioFixture();
  const episode = createScriptEpisode({
    ...fixture,
    settings: imported({...DEFAULT_SCRIPT_SETTINGS, text: 'Hello.', motion: 'idle', camera: 'close'}),
    minimumSeconds: 8,
  });
  const evaluate = compileEpisode(episode);
  const y = (frame) => evaluate(frame).actors[0].pose.hips.position[1];
  const steps = [];
  for (let frame = 45; frame <= 75; frame += 1) steps.push(Math.abs(y(frame) - y(frame - 1)));
  assert.ok(Math.max(...steps) < 0.05, `wrap step ${Math.max(...steps)}`);
  const sequential = [50, 59, 60, 61, 70].map((frame) => evaluate(frame));
  for (const frame of [70, 60, 50, 61, 59]) {
    assert.deepEqual(evaluate(frame), sequential[[50, 59, 60, 61, 70].indexOf(frame)]);
  }
  const wave = createScriptEpisode({
    ...fixture,
    settings: imported({...DEFAULT_SCRIPT_SETTINGS, text: 'Hello.', motion: 'wave-idle', camera: 'medium'}),
    minimumSeconds: 8,
  });
  const played = compileEpisode(wave);
  const join = Math.floor(fixture.wave.duration * 30);
  const across = [];
  for (let frame = join - 2; frame <= join + 20; frame += 1) {
    const before = played(frame - 1).actors[0].pose.hips.position;
    const after = played(frame).actors[0].pose.hips.position;
    across.push(Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2]));
  }
  assert.ok(Math.max(...across) < 0.05, `handoff step ${Math.max(...across)}`);
});

test('music idle defaults to PoseLab Neutral Idle, not the imported swing', () => {
  const yQuat = (degrees) => {
    const half = degrees * Math.PI / 360;
    return [0, Math.sin(half), 0, Math.cos(half)];
  };
  const step = (left, right) => {
    const dot = Math.min(1, Math.abs(left.reduce((sum, value, index) => sum + value * right[index], 0)));
    return 2 * Math.acos(dot) * 180 / Math.PI;
  };
  const idle = {
    duration: 2.9,
    keyframes: [0, 14, 15, 16, 87].map((frame) => ({
      time: frame / 30,
      easing: 'linear',
      pose: {leftUpperArm: {rotation: yQuat(frame === 15 ? 19 : 0)}},
    })),
  };
  const fixture = studioFixture();
  const episode = createScriptEpisode({
    ...fixture, idle,
    settings: {...DEFAULT_SCRIPT_SETTINGS, text: 'Hello.', motion: 'idle', camera: 'close'},
    minimumSeconds: 8,
  });
  const evaluate = compileEpisode(episode);
  const neutral = neutralIdleSequence('0');
  const baked = evaluate(45).actors[0].pose;
  const expected = evaluateLoopingPose(neutral, 45 / 30);
  assert.ok(step(baked.leftUpperArm.rotation, expected.leftUpperArm.rotation) < 0.05);
  assert.ok(step(baked.head.rotation, expected.head.rotation) < 0.05);
  let arm = 0, head = 0, hips = 0;
  for (let frame = 1; frame < episode.durationFrames; frame += 1) {
    const before = evaluate(frame - 1).actors[0].pose;
    const after = evaluate(frame).actors[0].pose;
    arm = Math.max(arm, step(before.leftUpperArm.rotation, after.leftUpperArm.rotation));
    head = Math.max(head, step(before.head.rotation, after.head.rotation));
    hips = Math.max(hips, step(before.hips.rotation, after.hips.rotation));
  }
  assert.ok(arm < 1.6, `neutral arm ${arm}`);
  assert.ok(head < 1.6, `neutral head ${head}`);
  assert.ok(hips < 1.6, `neutral hips ${hips}`);
  assert.deepEqual(evaluate(120), compileEpisode(episode)(120));
  assert.throws(() => validateScriptSettings({...DEFAULT_SCRIPT_SETTINGS, idleClip: 'happy'}), /Idle clip/);
});

test('imported idle eases a spike without pinning steps at 2°', () => {
  const yQuat = (degrees) => {
    const half = degrees * Math.PI / 360;
    return [0, Math.sin(half), 0, Math.cos(half)];
  };
  const fps = 30;
  const frames = 87;
  const angle = (frame, start, count, stepDegrees) => {
    if (frame < start || frame >= start + count * 2) return 0;
    const into = frame - start + 1;
    return (into <= count ? into : count * 2 - into + 1) * stepDegrees;
  };
  const idle = {
    duration: frames / fps,
    keyframes: Array.from({length: frames + 1}, (_, frame) => ({
      time: frame / fps,
      easing: 'linear',
      pose: {leftUpperArm: {rotation: yQuat(angle(frame, 15, 6, 19))}},
    })),
  };
  const step = (left, right) => {
    const dot = Math.min(1, Math.abs(left.reduce((sum, value, index) => sum + value * right[index], 0)));
    return 2 * Math.acos(dot) * 180 / Math.PI;
  };
  const stepsOf = (episode) => {
    const evaluate = compileEpisode(episode);
    const steps = [];
    for (let frame = 1; frame < episode.durationFrames; frame += 1) {
      const before = evaluate(frame - 1).actors[0].pose.leftUpperArm?.rotation ?? [0, 0, 0, 1];
      const after = evaluate(frame).actors[0].pose.leftUpperArm?.rotation ?? [0, 0, 0, 1];
      steps.push(step(before, after));
    }
    return steps;
  };
  const fixture = studioFixture();
  const settings = imported({...DEFAULT_SCRIPT_SETTINGS, text: 'Hello.', motion: 'idle', camera: 'close'});
  const eased = stepsOf(createScriptEpisode({...fixture, idle, settings, minimumSeconds: 8}));
  const peak = Math.max(...eased);
  const pinned = eased.filter((value) => Math.abs(value - 2) < 0.05).length / eased.length;
  assert.ok(peak < 12 && peak > 4, `eased peak ${peak}`);
  assert.ok(pinned < 0.2, `pinned ${pinned}`);
  const raw = stepsOf(createScriptEpisode({...fixture, idle, settings: {...settings, idleCalm: false}, minimumSeconds: 8}));
  assert.ok(Math.max(...raw) > 15);
  const wave = {
    duration: 1,
    keyframes: [0, 10, 11, 30].map((frame) => ({
      time: frame / fps,
      easing: 'linear',
      pose: {leftUpperArm: {rotation: yQuat(frame >= 11 ? 19 : 0)}},
    })),
  };
  const gestured = createScriptEpisode({
    ...fixture, wave, idle,
    settings: {...settings, motion: 'wave-idle', camera: 'medium'},
    minimumSeconds: 8,
  });
  const gestureStep = step(
    compileEpisode(gestured)(10).actors[0].pose.leftUpperArm.rotation,
    compileEpisode(gestured)(11).actors[0].pose.leftUpperArm.rotation,
  );
  assert.ok(gestureStep > 15, `wave step ${gestureStep}`);
  assert.throws(() => validateScriptSettings({...settings, idleCalm: 'no'}), /Idle calm/);
});

test('Script Studio close-ups get the ECU follow recipe; medium stays untouched', () => {
  const fixture = studioFixture();
  fixture.baseEpisode.shots = fixture.baseEpisode.shots.map((shot, index) => ({
    ...shot,
    camera: {...shot.camera, position: [index, 1.4, 3 - index * 0.4], fov: [38, 30, 25][index]},
  }));
  const text = 'Hello there.';
  const stillClose = createScriptEpisode({
    ...fixture,
    settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', camera: 'close', reactivity: 'off', idleClip: 'imported'},
  });
  assert.deepEqual(stillClose.shots[0].camera.follow, CLOSE_UP_FOLLOW);
  assert.equal(stillClose.shots[0].camera.pitchDegrees, CLOSE_UP_PITCH_DEGREES);
  assert.equal(stillClose.shots[0].performances[0].reactivity, undefined);

  const subtleClose = createScriptEpisode({
    ...fixture,
    settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', camera: 'close', reactivity: 'subtle', idleClip: 'imported'},
  });
  assert.deepEqual(subtleClose.shots[0].camera.follow, CLOSE_UP_FOLLOW);
  assert.equal(subtleClose.shots[0].camera.pitchDegrees, undefined);
  assert.deepEqual(subtleClose.shots[0].performances[0].reactivity.roll, CLOSE_UP_ROLL);
  assert.equal(subtleClose.shots[0].performances[0].reactivity.liftDegrees, CLOSE_UP_LIFT_DEGREES);

  const source1 = createScriptEpisode({
    ...fixture,
    settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', camera: 'close', reactivity: 'lively', idleClip: 'imported', sourceVrm: '1'},
  });
  assert.equal(source1.shots[0].performances[0].reactivity.liftDegrees, -CLOSE_UP_LIFT_DEGREES);

  const medium = createScriptEpisode({
    ...fixture,
    settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', camera: 'medium', reactivity: 'subtle', idleClip: 'imported'},
  });
  assert.equal(medium.shots[0].camera.follow, undefined);
  assert.equal(medium.shots[0].camera.pitchDegrees, undefined);
  assert.equal(medium.shots[0].performances[0].reactivity.roll, undefined);
  assert.equal(medium.shots[0].performances[0].reactivity.liftDegrees, undefined);

  const cuts = createScriptEpisode({
    ...fixture,
    settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', camera: 'cuts', reactivity: 'subtle', idleClip: 'imported'},
    minimumSeconds: 8,
  });
  assert.equal(cuts.shots.length, 3);
  assert.equal(cuts.shots[0].camera.follow, undefined);
  assert.equal(cuts.shots[1].camera.follow, undefined);
  assert.deepEqual(cuts.shots[2].camera.follow, CLOSE_UP_FOLLOW);
  assert.deepEqual(cuts.shots[2].performances[0].reactivity.roll, CLOSE_UP_ROLL);
  assert.equal(cuts.shots[0].performances[0].reactivity.liftDegrees, undefined);
  assert.equal(cuts.shots[2].performances[0].reactivity.liftDegrees, CLOSE_UP_LIFT_DEGREES);

  const storyboard = createScriptEpisode({
    ...fixture,
    settings: {
      ...DEFAULT_SCRIPT_SETTINGS,
      text: 'A first scene.\n\nA second scene.\n\nA final scene.',
      motion: 'idle',
      camera: 'storyboard',
      shotCameras: ['wide', 'close', 'medium'],
      reactivity: 'subtle',
      idleClip: 'imported',
    },
  });
  assert.equal(storyboard.shots[0].camera.follow, undefined);
  assert.deepEqual(storyboard.shots[1].camera.follow, CLOSE_UP_FOLLOW);
  assert.equal(storyboard.shots[2].camera.follow, undefined);
  assert.equal(storyboard.shots[1].performances[0].reactivity.liftDegrees, CLOSE_UP_LIFT_DEGREES);
  assert.equal(storyboard.shots[2].performances[0].reactivity.liftDegrees, undefined);

  const pitched = evaluateEpisodeAtFrame(stillClose, 30);
  assert.ok(pitched.camera.position[1] < stillClose.shots[0].camera.position[1] - 0.01);

  const lifted = evaluateEpisodeAtFrame(subtleClose, 30).actors[0].pose;
  const flat = evaluateEpisodeAtFrame(medium, 30).actors[0].pose;
  assert.ok(eulerYXZ(lifted.head.rotation).pitch < eulerYXZ(flat.head.rotation).pitch - 0.02);
  assert.deepEqual(evaluateEpisodeAtFrame(subtleClose, 30), compileEpisode(subtleClose)(30));
});
