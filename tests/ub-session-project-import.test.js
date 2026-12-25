import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { buildUbImportPlan } from "../bridges/ub-session/read-session.mjs";

const require = createRequire(import.meta.url);
const importer = require("./.compiled-core/project/ubImport.js");
const factory = require("./.compiled-core/domain/projectFactory.js");
const sessionMod = require("./.compiled-core/project/ProjectSession.js");

function ubSession(overrides = {}) {
  return {
    schema: "ubridge-0.1/test", session_id: "ub-import-001", valid: true, tempo_bpm: 120,
    write_back_enabled: false,
    tracks: [{ id: "t1", name: "Drums", kind: "midi" }, { id: "t2", name: "Audio", kind: "audio" }],
    assets: [{ id: "a1", bytes: 16, required: true, source_path: "C:\\private\\kick.wav" }],
    pads: [{ id: "p1", index: 0, midi_note: 36, program_id: "prog", asset_id: "a1", level: 1, pan: 0 }],
    midi_events: [{ id: "e1", track_id: "t1", channel: 10, note: 36, velocity: 100, tick: 0, duration_ticks: 120 }],
    ...overrides,
  };
}

function asset(id = "a1") {
  return { id, mediaType: "audio", contentHash: "sha256:" + "a".repeat(64), originalName: "kick.wav",
    mimeType: "audio/wav", byteLength: 16, durationSeconds: 0.5, sampleRate: 48000, channels: 1,
    createdAt: "2026-12-25T00:00:00Z", tags: [], metadata: {} };
}

function memoryRepo() {
  const saved = new Map();
  return { saved, get: async id => saved.get(id) ?? null, save: async p => { saved.set(p.id, structuredClone(p)); },
    list: async () => [...saved.values()].map(p => ({ id: p.id, title: p.title, updatedAt: p.updatedAt })),
    delete: async id => { saved.delete(id); } };
}

test("UB session imports into a canonical Poietek project with resolved audio and preserved MIDI metadata", () => {
  const { plan } = buildUbImportPlan(JSON.stringify(ubSession()));
  const project = importer.applyUbImportPlan(plan, { resolveAsset: () => asset() });
  assert.equal(project.schemaVersion, "1.1.0");
  assert.equal(project.title, "UB Import — ub-import-001");
  assert.equal(project.tempoMap[0].bpm, 120);
  assert.equal(project.tracks.length, 2);
  assert.equal(project.assets.length, 1);
  const audioTrack = project.tracks.find(t => t.type === "audio");
  assert.equal(audioTrack.clips.length, 1);
  assert.equal(audioTrack.clips[0].assetId, "a1");
  assert.equal(audioTrack.clips[0].startTick, 0);
  const ub = project.extensions.universalBridge;
  assert.equal(ub.sessionId, "ub-import-001");
  assert.equal(ub.writeBackAllowed, false);
  assert.equal(ub.midiEvents.length, 1);
  assert.equal(ub.pads[0].midiNote, 36);
  assert.equal(project.tracks.some(t => t.type === "midi" && t.id === "t1"), true);
});

test("required asset failure rejects import before mutating ProjectSession", async () => {
  const { plan } = buildUbImportPlan(JSON.stringify(ubSession()));
  const repo = memoryRepo();
  const session = new sessionMod.ProjectSession(factory.createBlankProject("Existing"), repo);
  await session.mutate(p => ({ ...p, title: "Saved" }));
  await assert.rejects(
    () => importer.importUbSessionIntoSession({ session, plan, options: {} }),
    /required asset unresolved/,
  );
  assert.equal(session.getSnapshot().title, "Saved");
});

test("imported project persists, supports save/reopen, undo/redo and failed asset verification", async () => {
  const { plan } = buildUbImportPlan(JSON.stringify(ubSession()));
  const repo = memoryRepo();
  const session = await importer.createUbImportedSession({ plan, repository: repo, options: { resolveAsset: () => asset() } });
  const id = session.getSnapshot().id;
  const reopened = await repo.get(id);
  assert.equal(reopened.tracks.find(t => t.type === "audio").clips[0].assetId, "a1");
  await session.undo();
  assert.equal(session.getSnapshot().title, "Untitled Project");
  await session.redo();
  assert.equal(session.getSnapshot().title, "UB Import — ub-import-001");
  assert.throws(() => importer.applyUbImportPlan(plan, { resolveAsset: () => asset(), verifyAsset: () => false }), /asset verification failed/);
  assert.throws(() => importer.applyUbImportPlan({ ...plan, writeBackAllowed: true }), /write-back must remain disabled/);
});

test("canonical import independently rejects malformed or duplicate plan data", () => {
  const {plan}=buildUbImportPlan(JSON.stringify(ubSession()));
  const options={resolveAsset:()=>asset()};
  for(const tempoBpm of [19,301]) assert.throws(()=>importer.applyUbImportPlan({...plan,tempoBpm},options),/invalid tempo/);
  assert.throws(()=>importer.applyUbImportPlan({...plan,planDigestSha256:"invalid"},options),/malformed plan digest/);
  const optional={id:"missing",bytes:null,required:false};
  assert.throws(()=>importer.applyUbImportPlan({...plan,assets:[optional,optional]},{}),/duplicate asset/);
  assert.throws(()=>importer.applyUbImportPlan({...plan,midiEvents:[...plan.midiEvents,...plan.midiEvents]},options),/duplicate MIDI/);
  assert.throws(()=>importer.applyUbImportPlan({...plan,pads:[...plan.pads,...plan.pads]},options),/duplicate pad/);
  assert.throws(()=>importer.applyUbImportPlan({...plan,midiEvents:[{...plan.midiEvents[0],trackId:"missing"}]},options),/invalid or duplicate MIDI/);
});
