import test from 'node:test';
import assert from 'node:assert/strict';
import {compileDialogue} from '../src/dialogue.mjs';
import {compileEpisode, evaluateEpisodeAtFrame, validateEpisode, EPISODE_SCHEMA} from '../src/episode.mjs';
import {createScriptEpisode, DEFAULT_SCRIPT_SETTINGS, validateScriptSettings} from '../src/script-project.mjs';
import {studioFixture} from './script-project.test.mjs';
import {canonicalExpressionName} from '../src/expression-names.mjs';
import {sampleGroove} from '../src/music.mjs';
import {
  applyMeasuredAim, applyReactivity, boneLookEyeRotations, eulerYXZ, lookAngles, pointAimDirection, pointHandRotations,
  quatYXZ, resolveExpressionWeights, rightArmHand, rotateVector, solveRightArm,
} from '../src/reactive-motion.mjs';

const close = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v) => {
  const length = Math.hypot(...v);
  return v.map((entry) => entry / length);
};

function episode(mutate) {
  const value = {
    schema: EPISODE_SCHEMA, fps: 30, durationFrames: 60,
    actors: [{id: 'a', assetId: 'synthetic'}],
    shots: [{
      id: 'shot', startFrame: 0, durationFrames: 60,
      camera: {position: [0, 1.5, 3], target: [0, 1.4, 0], fov: 32},
      performances: [{
        actorId: 'a',
        sequence: {duration: 2, keyframes: [
          {time: 0, pose: {hips: {position: [0, 0, 0]}, rightUpperArm: {rotation: [0, 0, -0.259, 0.966]}}},
          {time: 2, pose: {hips: {position: [0.2, 0, 0]}, rightUpperArm: {rotation: [0, 0, -0.259, 0.966]}}},
        ]},
      }],
    }],
  };
  mutate?.(value);
  return value;
}

test('look quaternion sends +Z toward the target', () => {
  const from = [0, 1.5, 0.02];
  const targets = [[0, 1.5, 3], [1.4, 1.5, 2], [-0.8, 2.4, 1.6], [0.2, 0.4, 2]];
  for (const to of targets) {
    const {yaw, pitch} = lookAngles(from, to);
    const forward = rotateVector(quatYXZ(yaw, pitch, 0), [0, 0, 1]);
    const direction = unit([to[0] - from[0], to[1] - from[1], to[2] - from[2]]);
    assert.ok(dot(unit(forward), direction) > 0.999, `look missed ${to}`);
  }
  assert.ok(lookAngles([0, 1.5, 0], [1, 1.5, 2]).yaw > 0);
  assert.ok(lookAngles([0, 1.5, 0], [0, 3, 2]).pitch < 0);
});

test('canonical right-arm CCD reaches the same target every time', () => {
  const target = [0.04, 0.1, 0.4];
  const first = solveRightArm(target);
  const error = Math.hypot(...rightArmHand(first).map((value, index) => value - first.goal[index]));
  assert.ok(error < 0.02, `hand error ${error}`);
  for (let i = 0; i < 5; i += 1) assert.deepEqual(solveRightArm(target), first);
  const alongRest = solveRightArm([-0.45, 0, 0.02]);
  assert.ok(1 - Math.abs(first.upper[3]) > 1 - Math.abs(alongRest.upper[3]));
});

test('point aim blends onto the clip instead of replacing it', () => {
  const pose = {
    hips: {position: [0.2, 0, 0], rotation: [0, 0, 0, 1]},
    rightUpperArm: {rotation: [0, 0, -0.259, 0.966], position: [0, 0, 0]},
    rightLowerArm: {rotation: [0, 0.383, 0, 0.924], position: [0, 0, 0]},
  };
  const before = structuredClone(pose);
  const camera = {position: [0.2, 1.4, 2.2], target: [0, 1.4, 0], fov: 30};
  const reactivity = {look: 'off', head: 0, torso: 0, arm: 0.5, expression: 0, autoBeats: false,
    beats: [{frame: 8, kind: 'point', strength: 1, duration: 16}]};
  const applied = applyReactivity({
    reactivity, pose, expressions: {happy: 0.25}, frame: 16, fps: 30, camera, previousCamera: camera,
    actorIndex: 0, actorCount: 1, shotStart: 0, shotEnd: 40,
  });
  assert.deepEqual(pose, before);
  assert.equal(applied.expressions.happy, 0.25);
  assert.deepEqual(applied.pose.hips, pose.hips);
  const qdot = (a, b) => Math.abs(a.reduce((sum, value, index) => sum + value * b[index], 0));
  assert.ok(qdot(pose.rightUpperArm.rotation, applied.pose.rightUpperArm.rotation) < 0.99);
  assert.ok(applied.motion.aim.weight > 0.7 && applied.motion.aim.weight < 1);
  const hand = unit(rightArmHand({
    upper: applied.pose.rightUpperArm.rotation,
    lower: applied.pose.rightLowerArm.rotation,
  }));
  assert.ok(hand[2] > 0.7, `hand stayed off-axis ${hand}`);
  assert.equal(applied.motion.beat, 'point');
  assert.deepEqual(applyReactivity({
    reactivity, pose: before, expressions: {happy: 0.25}, frame: 16, fps: 30, camera, previousCamera: camera,
    actorIndex: 0, actorCount: 1, shotStart: 0, shotEnd: 40,
  }), applied);
});

test('a wide lively point stays in the forward cone and an A-pose rest does not hang', () => {
  const wide = {position: [0.25, 1.05, 3.5], target: [0, 0.92, 0], fov: 38};
  const direction = pointAimDirection(wide, 0, 1, 0);
  assert.ok(dot(direction, [0, 0, 1]) > 0.94, `wide aim left the cone ${direction}`);
  assert.ok(direction[1] > -0.05, `wide aim dropped ${direction}`);
  const pose = {
    rightUpperArm: {rotation: [0, 0, 0, 1], position: [0, 0, 0]},
    rightLowerArm: {rotation: [0, 0, 0, 1], position: [0, 0, 0]},
  };
  const lively = applyReactivity({
    reactivity: {look: 'camera', head: 0.78, torso: 0.42, arm: 0.62, expression: 0, autoBeats: false,
      beats: [{frame: 8, kind: 'point', strength: 1, duration: 16}]},
    pose, expressions: {}, frame: 16, fps: 30, camera: wide, previousCamera: wide,
    actorIndex: 0, actorCount: 1, shotStart: 0, shotEnd: 40,
  });
  assert.ok(lively.motion.aim.weight > 0.9);
  assert.ok(dot(lively.motion.aim.direction, [0, 0, 1]) > 0.94);
  const livelyHand = unit(rightArmHand({
    upper: lively.pose.rightUpperArm.rotation,
    lower: lively.pose.rightLowerArm.rotation,
  }));
  assert.ok(livelyHand[2] > 0.8, `lively hand ${livelyHand}`);
  const subtle = applyReactivity({
    reactivity: {look: 'off', head: 0, torso: 0, arm: 0.28, expression: 0, autoBeats: false,
      beats: [{frame: 8, kind: 'point', strength: 1, duration: 16}]},
    pose, expressions: {}, frame: 16, fps: 30, camera: wide, previousCamera: wide,
    actorIndex: 0, actorCount: 1, shotStart: 0, shotEnd: 40,
  });
  const qdot = (a, b) => Math.abs(a.reduce((sum, value, index) => sum + value * b[index], 0));
  assert.ok(subtle.motion.aim.weight < 0.25);
  assert.ok(qdot(pose.rightUpperArm.rotation, subtle.pose.rightUpperArm.rotation) > 0.95);
  const upperRest = unit([-0.45, -0.85, 0.15]);
  const lowerRest = unit([-0.25, -0.92, 0.2]);
  const measured = applyMeasuredAim({
    upper: [0, 0, 0, 1], lower: [0, 0, 0, 1], direction, weight: 1,
    upperRest, lowerRest, upperLength: 0.27, lowerLength: 0.24,
  });
  const measuredHand = unit(measured.hand);
  assert.ok(dot(measuredHand, direction) > 0.9, `A-pose hand ${measuredHand}`);
  assert.ok(measuredHand[2] > 0.75 && measuredHand[1] > -0.2, `A-pose hand hung ${measuredHand}`);
  assert.deepEqual(applyMeasuredAim({
    upper: [0, 0, 0, 1], lower: [0, 0, 0, 1], direction, weight: 1,
    upperRest, lowerRest, upperLength: 0.27, lowerLength: 0.24,
  }), measured);
});

test('a point extends the arm and curls the hand into a finger point', () => {
  const lengths = 0.27 + 0.24;
  const solved = solveRightArm([0, 0.02, 1].map((value) => value * 0.96 * lengths / Math.hypot(0, 0.02, 1)));
  const hand = rightArmHand(solved);
  assert.ok(Math.hypot(...hand) > 0.9 * lengths, `reach ${Math.hypot(...hand)}`);
  assert.ok(dot(unit(hand), [0, 0, 1]) > 0.9);
  const fingers = pointHandRotations();
  const index = unit(rotateVector(fingers.rightIndexProximal, [-1, 0, 0]));
  const middle = unit(rotateVector(fingers.rightMiddleProximal, [-1, 0, 0]));
  const thumb = unit(rotateVector(fingers.rightHand, [0, 0, 1]));
  assert.ok(dot(index, [-1, 0, 0]) > 0.98, `index curled ${index}`);
  assert.ok(middle[1] < -0.7, `middle did not curl into the palm ${middle}`);
  assert.ok(thumb[1] > 0.4, `thumb hung down ${thumb}`);
  const wide = {position: [0.25, 1.05, 3.5], target: [0, 0.92, 0], fov: 38};
  const applied = applyReactivity({
    reactivity: {look: 'off', head: 0, torso: 0, arm: 0.62, expression: 0, autoBeats: false,
      beats: [{frame: 8, kind: 'point', strength: 1, duration: 16}]},
    pose: {}, expressions: {}, frame: 16, fps: 30, camera: wide, previousCamera: wide,
    actorIndex: 0, actorCount: 1, shotStart: 0, shotEnd: 40,
  });
  const posedIndex = unit(rotateVector(applied.pose.rightIndexProximal.rotation, [-1, 0, 0]));
  const posedMiddle = unit(rotateVector(applied.pose.rightMiddleProximal.rotation, [-1, 0, 0]));
  assert.ok(dot(posedIndex, [-1, 0, 0]) > 0.95);
  assert.ok(posedMiddle[1] < -0.6);
  assert.ok(rotateVector(applied.pose.rightHand.rotation, [0, 0, 1])[1] > 0.35);
});

test('an active look fades stacked head tilt', () => {
  const clip = quatYXZ(0.55, 0.25, 0);
  const pose = {
    head: {rotation: [...clip], position: [0, 0, 0]},
    neck: {rotation: [...clip], position: [0, 0, 0]},
  };
  const camera = {position: [1.6, 1.5, 1.2], target: [0, 1.4, 0], fov: 32};
  const reactivity = {look: 'camera', head: 0.78, torso: 0.42, arm: 0, expression: 0, autoBeats: false};
  const input = {reactivity, expressions: {}, frame: 8, fps: 30, camera, previousCamera: camera,
    actorIndex: 0, actorCount: 1, shotStart: 0, shotEnd: 40};
  const stacked = applyReactivity({...input, pose});
  const fromRest = applyReactivity({...input, pose: {}});
  assert.deepEqual(stacked.pose.head.rotation, fromRest.pose.head.rotation);
  const angle = (q) => 2 * Math.acos(Math.min(1, Math.abs(q[3])));
  assert.ok(angle(stacked.pose.head.rotation) < angle(clip) * 0.8);
  const eyes = boneLookEyeRotations(stacked.motion.lookYaw, stacked.motion.lookPitch, {
    horizontalInner: (degrees) => degrees * 0.2,
    horizontalOuter: (degrees) => degrees * 0.5,
    verticalDown: (degrees) => degrees * 0.25,
    verticalUp: (degrees) => degrees * 0.4,
  });
  const left = rotateVector(eyes.left, [0, 0, 1]);
  const right = rotateVector(eyes.right, [0, 0, 1]);
  assert.ok(left[0] > right[0]);
  const full = boneLookEyeRotations(Math.PI / 2, 0);
  close(angle(full.left), 10 * Math.PI / 180, 1e-4);
});

test('optional reactive expressions are skipped and authored names are not', () => {
  const available = new Set(['aa', 'happy']);
  assert.deepEqual(resolveExpressionWeights(
    {aa: 0.4, happy: 0.2, lookLeft: 0.5, blink: 1},
    (name) => available.has(name),
    new Set(),
    'a',
  ), [['aa', 0.4], ['happy', 0.2]]);
  assert.throws(() => resolveExpressionWeights({happy: 0.2}, () => false, new Set(['happy']), 'a'), /happy/);
  assert.throws(() => resolveExpressionWeights({aa: 1}, () => false, new Set(), 'a'), /aa/);
  const vrm0 = new Set(['Surprised', 'joy', 'fun', 'sorrow', 'aa']);
  assert.deepEqual(resolveExpressionWeights(
    {surprised: 0.4, happy: 0.2, relaxed: 0.1, sad: 0.05, lookLeft: 0.3, aa: 0.6},
    (name) => vrm0.has(name),
    new Set(),
    'a',
  ), [['Surprised', 0.4], ['joy', 0.2], ['fun', 0.1], ['sorrow', 0.05], ['aa', 0.6]]);
  assert.equal(canonicalExpressionName('Joy'), 'happy');
  assert.equal(canonicalExpressionName('Surprised'), 'surprised');
  assert.equal(canonicalExpressionName('Curious'), 'Curious');
  assert.throws(() => resolveExpressionWeights({surprised: 1}, () => false, new Set(['surprised']), 'a'), /surprised/);
});

test('reactivity is seek-stable and absent blocks match the clip', () => {
  const plain = episode();
  const reactive = episode((value) => {
    value.dialogue = compileDialogue({text: 'Hi. Wow!', actorId: 'a', fps: 30, wordsPerMinute: 160, mouthStrength: 0.7});
    value.shots[0].camera.motion = [
      {frame: 0, position: [0, 1.5, 3], target: [0, 1.4, 0], fov: 32, easing: 'easeOutCubic'},
      {frame: 24, position: [0.35, 1.55, 2.4], target: [0, 1.45, 0], fov: 28},
      {frame: 60, position: [0.35, 1.55, 2.4], target: [0, 1.45, 0], fov: 28},
    ];
    value.shots[0].performances[0].reactivity = {
      look: 'camera', head: 0.8, torso: 0.4, arm: 0.6, expression: 0.7,
      intensityCues: [{frame: 30, intensity: 1, duration: 10}],
    };
  });
  const straight = episode((value) => {
    value.shots[0].performances[0].reactivity = {look: 'off', head: 0, torso: 0, arm: 0, expression: 0, autoBeats: false};
  });
  validateEpisode(reactive);
  const sequential = Array.from({length: 60}, (_, frame) => evaluateEpisodeAtFrame(reactive, frame));
  const order = [...sequential.keys()].reverse().filter((_, index) => index % 2 === 0)
    .concat(sequential.map((_, index) => index).filter((index) => index % 2 === 1));
  for (const frame of order) assert.deepEqual(evaluateEpisodeAtFrame(reactive, frame), sequential[frame]);
  assert.equal(evaluateEpisodeAtFrame(plain, 10).actors[0].motion, undefined);
  assert.deepEqual(evaluateEpisodeAtFrame(straight, 10).actors[0].pose, evaluateEpisodeAtFrame(plain, 10).actors[0].pose);
  assert.deepEqual(evaluateEpisodeAtFrame(straight, 10).actors[0].expressions, evaluateEpisodeAtFrame(plain, 10).actors[0].expressions);
  assert.ok(sequential.some((state) => state.actors[0].motion.beat === 'nod'));
  assert.ok(sequential.some((state) => state.actors[0].motion.beat === 'point'));
  assert.ok(sequential[20].actors[0].pose.head);
  assert.ok(sequential[34].actors[0].motion.intensity > sequential[52].actors[0].motion.intensity);
  const side = episode((value) => {
    value.shots[0].camera.position = [1.6, 1.5, 1.2];
    value.shots[0].performances[0].reactivity = {look: 'camera', head: 1, torso: 0, arm: 0, expression: 0, autoBeats: false};
  });
  const interest = episode((value) => {
    value.shots[0].performances[0].reactivity = {
      look: 'interest', interest: [-1.2, 1.5, 1.2], head: 1, torso: 0, arm: 0, expression: 0, autoBeats: false,
    };
  });
  assert.ok(evaluateEpisodeAtFrame(side, 8).actors[0].motion.lookYaw > 0.2);
  assert.ok(evaluateEpisodeAtFrame(interest, 8).actors[0].motion.lookYaw < -0.2);
  assert.notDeepEqual(evaluateEpisodeAtFrame(side, 8).actors[0].pose.head.rotation, evaluateEpisodeAtFrame(interest, 8).actors[0].pose.head.rotation);
  const first = evaluateEpisodeAtFrame(reactive, 21);
  first.actors[0].pose.head.rotation[0] = 3;
  first.actors[0].expressions.aa = 3;
  assert.deepEqual(evaluateEpisodeAtFrame(reactive, 21), sequential[21]);
});

test('mouth coupling keeps zero expression identical and tightens a vowel when enabled', () => {
  const dialogue = compileDialogue({text: 'alpha omega.', actorId: 'a', fps: 30, wordsPerMinute: 120, mouthStrength: 0.8});
  const base = episode((value) => { value.dialogue = dialogue; });
  const quiet = episode((value) => {
    value.dialogue = dialogue;
    value.shots[0].performances[0].reactivity = {look: 'off', head: 0, torso: 0, arm: 0, expression: 0, autoBeats: false};
  });
  const shaped = episode((value) => {
    value.dialogue = dialogue;
    value.shots[0].camera.position = [0, 1.5, 3];
    value.shots[0].performances[0].reactivity = {look: 'off', head: 0, torso: 0, arm: 0, expression: 1, autoBeats: false};
  });
  const sample = compileEpisode(base);
  const quietEval = compileEpisode(quiet);
  const shapedEval = compileEpisode(shaped);
  for (const frame of [0, 7, 15, 28, 40]) {
    assert.deepEqual(quietEval(frame).actors[0].expressions, sample(frame).actors[0].expressions);
    assert.deepEqual(quietEval(frame), quietEval(frame));
  }
  const changed = dialogue.mouthCues.some((cue) => {
    const frame = cue.startFrame;
    const left = sample(frame).actors[0].expressions;
    const right = shapedEval(frame).actors[0].expressions;
    return left[cue.shape] !== right[cue.shape];
  });
  assert.equal(changed, true);
  const blended = dialogue.mouthCues.some((cue, index) => {
    if (index === 0) return false;
    const previous = dialogue.mouthCues[index - 1];
    if (cue.startFrame - previous.endFrame > 3) return false;
    const frame = cue.startFrame;
    const weights = shapedEval(frame).actors[0].expressions;
    return weights[previous.shape] > 0 && weights[cue.shape] > 0;
  });
  assert.equal(blended, true);
  const end = dialogue.captions.at(-1).words.at(-1).endFrame + 1;
  assert.ok(shapedEval(Math.min(end, 59)).actors[0].expressions.blink > 0);
});

test('beats and intensity cues are shot-local when the shot starts after frame 0', () => {
  const rest = {duration: 2, keyframes: [{time: 0, pose: {}}, {time: 2, pose: {}}]};
  const camera = {position: [0, 1.5, 3], target: [0, 1.4, 0], fov: 32};
  const make = (beatFrame) => ({
    schema: EPISODE_SCHEMA, fps: 30, durationFrames: 180,
    actors: [{id: 'a', assetId: 'synthetic'}],
    shots: [
      {id: 'early', startFrame: 0, durationFrames: 90, camera, performances: [
        {actorId: 'a', sequence: rest},
      ]},
      {id: 'later', startFrame: 90, durationFrames: 90, camera, performances: [{
        actorId: 'a', sequence: rest,
        reactivity: {
          look: 'off', head: 0, torso: 0, arm: 1, expression: 0, autoBeats: false,
          beats: [{frame: beatFrame, kind: 'point', strength: 1, duration: 16}],
          intensityCues: [{frame: beatFrame, intensity: 1, duration: 8}],
        },
      }]},
    ],
  });
  const local = make(10);
  validateEpisode(local);
  const during = evaluateEpisodeAtFrame(local, 104);
  assert.equal(during.shotId, 'later');
  assert.equal(during.actors[0].motion.beat, 'point');
  assert.ok(during.actors[0].motion.point > 0.7);
  assert.ok(during.actors[0].motion.intensity > 0.9);
  assert.equal(evaluateEpisodeAtFrame(local, 14).actors[0].motion, undefined);
  assert.notEqual(evaluateEpisodeAtFrame(local, 90).actors[0].motion.beat, 'point');
  assert.throws(() => validateEpisode(make(100)), /frame/);
  const dialogue = compileDialogue({text: 'Wow!', actorId: 'a', fps: 30, wordsPerMinute: 160, mouthStrength: 0.7, startFrame: 96});
  const spoken = make(0);
  spoken.durationFrames = Math.max(180, dialogue.durationFrames);
  spoken.shots[1].durationFrames = spoken.durationFrames - 90;
  spoken.dialogue = dialogue;
  spoken.shots[1].performances[0].reactivity = {look: 'off', head: 0, torso: 0, arm: 0, expression: 0};
  validateEpisode(spoken);
  const word = dialogue.captions[0].words[0].startFrame;
  assert.ok(word >= 96);
  assert.equal(evaluateEpisodeAtFrame(spoken, word + 7).actors[0].motion.beat, 'point');
  assert.notEqual(evaluateEpisodeAtFrame(spoken, word - 90).actors[0].motion?.beat, 'point');
});

test('malformed reactivity is rejected and does not disturb the source episode', () => {
  const bad = [
    [(value) => { value.shots[0].performances[0].reactivity = {look: 'spring'}; }, /look/],
    [(value) => { value.shots[0].performances[0].reactivity = {look: 'camera', spring: true}; }, /spring/],
    [(value) => { value.shots[0].performances[0].reactivity = {look: 'interest'}; }, /interest/],
    [(value) => { value.shots[0].performances[0].reactivity = {look: 'camera', beats: [{frame: 0, kind: 'wave'}]}; }, /beat/],
    [(value) => { value.shots[0].performances[0].reactivity = {look: 'camera', beats: [{frame: 90, kind: 'nod'}]}; }, /frame/],
    [(value) => { value.shots[0].performances[0].reactivity = {look: 'camera', head: 2}; }, /head/],
  ];
  for (const [change, pattern] of bad) assert.throws(() => validateEpisode(episode(change)), pattern);
  assert.throws(() => validateScriptSettings({...DEFAULT_SCRIPT_SETTINGS, reactivity: 'physics'}), /reactivity preset/);
  assert.throws(() => validateScriptSettings({...DEFAULT_SCRIPT_SETTINGS, reactivityAmount: 1.2}), /Reactivity amount/);
});

test('Script Studio still defaults to the clip and can opt into lively offsets', () => {
  const fixture = studioFixture();
  const before = JSON.stringify(fixture);
  const text = 'Hello there. A second line!';
  const still = createScriptEpisode({...fixture, settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', reactivity: 'off', idleClip: 'imported'}});
  const lively = createScriptEpisode({...fixture, settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', reactivity: 'lively', reactivityAmount: 0.5, idleClip: 'imported'}});
  assert.equal(still.shots[0].performances[0].reactivity, undefined);
  assert.equal(lively.shots[0].performances[0].reactivity.look, 'camera');
  close(lively.shots[0].performances[0].reactivity.head, 0.39);
  assert.deepEqual(lively.shots[0].performances[0].reactivity.eyes, {blinkRate: 16, saccade: 0.2, seed: 1});
  assert.deepEqual(lively.shots[0].performances[0].reactivity.body, {breath: 0.425, sway: 0.175, seed: 1});
  assert.deepEqual(lively.shots[0].performances[0].reactivity.face, {
    idleMouth: 0.018, breathMouth: true, mood: 'off', gestures: true,
  });
  assert.deepEqual(lively.shots[0].performances[0].reactivity.groove, {
    speech: true, division: 'beat', amount: 0.375, phaseFrames: 0, roll: 0,
  });
  assert.equal(lively.shots[0].performances[0].reactivity.armDelayFrames, undefined);
  const stillFrame = compileEpisode(still)(90);
  const liveFrame = compileEpisode(lively)(90);
  close(stillFrame.actors[0].pose.hips.position[1], liveFrame.actors[0].pose.hips.position[1]);
  assert.equal(stillFrame.actors[0].pose.head, undefined);
  assert.ok(liveFrame.actors[0].pose.head);
  assert.deepEqual(liveFrame, compileEpisode(lively)(90));
  const legacy = createScriptEpisode({...fixture, settings: {text, wordsPerMinute: 150, mouthStrength: 0.7, motion: 'idle', camera: 'medium'}});
  assert.equal(legacy.shots[0].performances[0].reactivity, undefined);
  const directed = createScriptEpisode({...fixture, settings: {
    ...DEFAULT_SCRIPT_SETTINGS, text: 'one '.repeat(30).trim(), motion: 'idle', camera: 'directed', reactivity: 'subtle', revealWordIndex: 12,
    idleClip: 'imported',
  }});
  assert.deepEqual(directed.shots[0].performances[0].reactivity.eyes, {blinkRate: 14, saccade: 0, seed: 1});
  assert.deepEqual(directed.shots[0].performances[0].reactivity.body, {breath: 0.55, sway: 0.18, seed: 1});
  assert.deepEqual(directed.shots[0].performances[0].reactivity.face, {
    idleMouth: 0.025, breathMouth: true, mood: 'off', gestures: true,
  });
  assert.deepEqual(directed.shots[0].performances[0].reactivity.groove, {
    speech: true, division: 'beat', amount: 0.45, phaseFrames: 0, roll: 0,
  });
  assert.deepEqual(directed.shots[0].camera.follow, {target: 'head', lagFrames: 4, amount: 0.75, margin: 0.12});
  assert.deepEqual(directed.shots[0].performances[0].reactivity.roll, {scale: 0.25, maxDegrees: 4});
  assert.equal(directed.shots[0].performances[0].reactivity.liftDegrees, 6);
  const push = directed.dialogue.captions.flatMap((caption) => caption.words)[12].endFrame + 6;
  assert.equal(directed.shots[0].performances[0].reactivity.beats[0].frame, push);
  assert.equal(directed.shots[0].performances[0].reactivity.beats[0].kind, 'point');
  const atPush = compileEpisode(directed)(Math.min(push + 8, directed.durationFrames - 1));
  assert.equal(atPush.actors[0].motion.beat, 'point');
  assert.ok(atPush.actors[0].pose.rightUpperArm);
  assert.ok((atPush.actors[0].expressions.surprised ?? 0) > 0.1, 'speech point face stays on with face.gestures');
  assert.equal(JSON.stringify(fixture), before);
});

test('Script Studio subtle and lively blink through the silent hold after a short line', () => {
  const fixture = studioFixture();
  const text = 'GM.';
  const still = createScriptEpisode({
    ...fixture,
    settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', camera: 'close', reactivity: 'off', idleClip: 'imported'},
    minimumSeconds: 12,
  });
  const subtle = createScriptEpisode({
    ...fixture,
    settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', camera: 'close', reactivity: 'subtle', idleClip: 'imported'},
    minimumSeconds: 12,
  });
  const holdStart = still.dialogue.durationFrames;
  assert.ok(holdStart < still.durationFrames - 30);
  let stillPeak = 0;
  let subtlePeak = 0;
  for (let frame = holdStart; frame < still.durationFrames; frame += 1) {
    stillPeak = Math.max(stillPeak, evaluateEpisodeAtFrame(still, frame).actors[0].expressions.blink ?? 0);
    subtlePeak = Math.max(subtlePeak, evaluateEpisodeAtFrame(subtle, frame).actors[0].expressions.blink ?? 0);
  }
  assert.equal(stillPeak, 0);
  assert.ok(subtlePeak > 0.9, `subtle hold blink ${subtlePeak}`);
  assert.deepEqual(
    evaluateEpisodeAtFrame(subtle, holdStart + 40).actors[0].expressions,
    compileEpisode(subtle)(holdStart + 40).actors[0].expressions,
  );
});

test('Script Studio subtle breathes and rests the mouth through the silent hold', () => {
  const fixture = studioFixture();
  const text = 'GM.';
  const still = createScriptEpisode({
    ...fixture,
    settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', camera: 'close', reactivity: 'off', idleClip: 'imported'},
    minimumSeconds: 12,
  });
  const subtle = createScriptEpisode({
    ...fixture,
    settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', camera: 'close', reactivity: 'subtle', idleClip: 'imported'},
    minimumSeconds: 12,
  });
  const holdStart = still.dialogue.durationFrames;
  assert.ok(holdStart < still.durationFrames - 60);
  const cue = still.dialogue.mouthCues[0];
  const speakingMouth = evaluateEpisodeAtFrame(subtle, cue.startFrame + 1).actors[0].expressions;
  const bareSpeaking = evaluateEpisodeAtFrame(still, cue.startFrame + 1).actors[0].expressions;
  assert.equal(speakingMouth.oh ?? 0, bareSpeaking.oh ?? 0);
  assert.equal(speakingMouth.aa ?? 0, bareSpeaking.aa ?? 0);

  let stillBreath = 0;
  let subtleBreath = 0;
  let subtleMouth = 0;
  let chestDelta = 0;
  for (let frame = holdStart; frame < still.durationFrames; frame += 1) {
    const quiet = evaluateEpisodeAtFrame(still, frame).actors[0];
    const live = evaluateEpisodeAtFrame(subtle, frame).actors[0];
    stillBreath = Math.max(stillBreath, Math.abs(quiet.motion?.breath ?? 0));
    subtleBreath = Math.max(subtleBreath, Math.abs(live.motion?.breath ?? 0));
    subtleMouth = Math.max(subtleMouth, (live.expressions.oh ?? 0) + (live.expressions.aa ?? 0));
    const quietPitch = quiet.pose.chest ? eulerYXZ(quiet.pose.chest.rotation).pitch : 0;
    const livePitch = live.pose.chest ? eulerYXZ(live.pose.chest.rotation).pitch : 0;
    chestDelta = Math.max(chestDelta, Math.abs(livePitch - quietPitch));
  }
  assert.equal(stillBreath, 0);
  assert.ok(subtleBreath > 0.9, `subtle hold breath ${subtleBreath}`);
  assert.ok(subtleMouth >= 0.015 && subtleMouth <= 0.12, `subtle hold mouth ${subtleMouth}`);
  assert.ok(chestDelta > 0.005, `subtle chest breath delta ${chestDelta}`);
  assert.deepEqual(
    evaluateEpisodeAtFrame(subtle, holdStart + 45).actors[0].motion,
    compileEpisode(subtle)(holdStart + 45).actors[0].motion,
  );
});

test('Script Studio subtle reshapes speech auto-nods onto the groove curve', () => {
  const fixture = studioFixture();
  const text = 'Hello there. Next line.';
  const subtle = createScriptEpisode({
    ...fixture,
    settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', camera: 'medium', reactivity: 'subtle', idleClip: 'imported'},
  });
  assert.deepEqual(subtle.shots[0].performances[0].reactivity.groove, {
    speech: true, division: 'beat', amount: 0.45, phaseFrames: 0, roll: 0,
  });
  const sine = structuredClone(subtle);
  delete sine.shots[0].performances[0].reactivity.groove;
  const live = compileEpisode(subtle);
  const symmetric = compileEpisode(sine);
  const words = subtle.dialogue.captions.flatMap((caption) => caption.words);
  const secondSentence = words.find((word) => word.text === 'Next');
  assert.ok(secondSentence);
  const start = secondSentence.startFrame;

  assert.equal(live(0).actors[0].motion.grooveHead, 0);
  assert.equal(live(0).actors[0].motion.grooveNeck, 0);
  assert.equal(live(start - 1).actors[0].motion.grooveNeck, 0);

  let headPeakFrame = start;
  let headPeak = 0;
  let neckPeakFrame = start;
  let neckPeak = 0;
  let rebound = 0;
  let happyPeak = 0;
  for (let frame = start; frame < start + 24; frame += 1) {
    const actor = live(frame).actors[0];
    const head = actor.motion.grooveHead;
    const neck = actor.motion.grooveNeck;
    if (head > headPeak) {
      headPeak = head;
      headPeakFrame = frame;
    }
    if (neck > neckPeak) {
      neckPeak = neck;
      neckPeakFrame = frame;
    }
    rebound = Math.min(rebound, head);
    const happy = actor.expressions.happy ?? 0;
    happyPeak = Math.max(happyPeak, happy);
    close(happy, symmetric(frame).actors[0].expressions.happy ?? 0);
  }
  assert.ok(headPeak > 0.2, `groove nod ${headPeak}`);
  assert.ok(headPeakFrame > start && headPeakFrame <= start + 10, `groove peak ${headPeakFrame}`);
  assert.equal(headPeakFrame - neckPeakFrame, 2);
  assert.ok(rebound < 0, `groove rebound ${rebound}`);
  assert.ok(happyPeak > 0.1, `nod face ${happyPeak}`);
  assert.equal(live(headPeakFrame).actors[0].motion.beat, 'nod');
  assert.equal(live(start + 24).actors[0].motion.grooveHead, 0);
  assert.deepEqual(evaluateEpisodeAtFrame(subtle, headPeakFrame).actors[0].motion, live(headPeakFrame).actors[0].motion);
});

test('Script Studio speech groove adds no roll and scales down to zero', () => {
  const fixture = studioFixture();
  const text = 'Hello there. Next line.';
  for (const reactivity of ['subtle', 'lively']) {
    for (const reactivityAmount of [0, 1]) {
      const episode = createScriptEpisode({
        ...fixture,
        settings: {...DEFAULT_SCRIPT_SETTINGS, text, motion: 'idle', camera: 'medium', reactivity, reactivityAmount, idleClip: 'imported'},
      });
      const bare = structuredClone(episode);
      delete bare.shots[0].performances[0].reactivity.groove;
      const live = compileEpisode(episode);
      const plain = compileEpisode(bare);
      for (let frame = 0; frame < 90; frame += 3) {
        const actor = live(frame).actors[0];
        const other = plain(frame).actors[0];
        if (reactivityAmount === 0) {
          assert.equal(actor.motion.nod, 0);
          for (const bone of ['head', 'neck', 'chest', 'spine']) {
            const a = actor.pose[bone]?.rotation ?? [0, 0, 0, 1];
            const b = other.pose[bone]?.rotation ?? [0, 0, 0, 1];
            a.forEach((value, index) => close(value, b[index]));
          }
        } else {
          const groove = sampleGroove({
            frame, fps: 30, groove: episode.shots[0].performances[0].reactivity.groove,
            nodBeats: [{frame: 0, kind: 'nod', strength: 0.7, duration: 10}], lookActive: true,
          });
          assert.equal(groove.roll, 0);
        }
      }
    }
  }
  const nodBeats = [{frame: 0, kind: 'nod', strength: 1, duration: 10}];
  const rolled = (amount) => sampleGroove({frame: 7, fps: 30, groove: {speech: true, amount, roll: 1}, nodBeats}).roll;
  assert.ok(rolled(1) > 0);
  close(rolled(0.5), rolled(1) / 2);
  assert.equal(rolled(0), 0);
  const invalid = episode((value) => {
    value.shots[0].performances[0].reactivity = {look: 'camera', groove: {speech: 'yes'}};
  });
  assert.throws(() => validateEpisode(invalid), /groove\.speech/);
});
