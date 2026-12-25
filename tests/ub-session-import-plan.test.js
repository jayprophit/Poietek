import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildUbImportPlan, parseUbSession } from "../bridges/ub-session/read-session.mjs";

function syntheticSession(overrides = {}) {
  return {
    schema: "ubridge-0.1/test",
    session_id: "test-session",
    valid: true,
    tempo_bpm: 128,
    write_back_enabled: false,
    tracks: [{ id: "t1", name: "Drums", kind: "midi" }, { id: "t2", name: "Bass", kind: "audio" }],
    assets: [{ id: "a1", bytes: 1234, required: true, source_path: "C:\\Users\\private\\sample.wav" }],
    pads: [{ id: "p1", index: 0, midi_note: 36, program_id: "prog-1", asset_id: "a1", level: 0.8, pan: 0 }],
    midi_events: [{ id: "e1", track_id: "t1", channel: 10, note: 36, velocity: 100, tick: 0, duration_ticks: 120 }],
    ...overrides,
  };
}

describe("Universal Bridge import plan", () => {
  it("builds a path-redacted read-only plan with deterministic digest", () => {
    const { plan, reports } = buildUbImportPlan(JSON.stringify(syntheticSession()));
    assert.equal(plan.schema, "poietek.ub-import-plan/v1");
    assert.equal(plan.sessionId, "test-session");
    assert.equal(plan.writeBackAllowed, false);
    assert.equal(plan.tracks.length, 2);
    assert.equal(plan.assets[0].id, "a1");
    assert.ok(!JSON.stringify(plan).includes("Users"));
    assert.ok(!JSON.stringify(plan).includes("source_path"));
    assert.match(plan.planDigestSha256, /^[0-9a-f]{64}$/);
    assert.equal(Array.isArray(reports), true);
    const again = buildUbImportPlan(JSON.stringify(syntheticSession())).plan;
    assert.equal(again.planDigestSha256, plan.planDigestSha256);
  });

  it("rejects invalid or unsafe sessions without admitting write-back", () => {
    assert.throws(() => buildUbImportPlan("[]"), /invalid JSON|session must/);
    assert.throws(() => buildUbImportPlan(JSON.stringify(syntheticSession({ valid: false }))), /not marked valid/);
    assert.throws(() => buildUbImportPlan(JSON.stringify(syntheticSession({ tempo_bpm: 999 }))), /tempo_bpm/);
    assert.throws(() => buildUbImportPlan(JSON.stringify(syntheticSession({ tracks: [{ id: "x" }, { id: "x" }] }))), /duplicate track/);
    assert.throws(() => buildUbImportPlan(JSON.stringify(syntheticSession({ pads: [{ index: 0, asset_id: "missing" }] }))), /unknown asset/);
    assert.throws(() => buildUbImportPlan(JSON.stringify(syntheticSession({ midi_events: [{ channel: 99, note: 36, velocity: 100, tick: 0, duration_ticks: 1 }] }))), /invalid midi/);
  });

  it("preserves write-back disabled reporting", () => {
    const { reports } = parseUbSession(JSON.stringify(syntheticSession()));
    const wb = reports.find(r => r.capabilityId === "ub.session.writeback");
    assert.equal(wb.state, "unavailable");
    assert.equal(wb.reasonCode, "WRITEBACK_DISABLED");
  });
});

describe("UB import boundary regression", () => {
  it("never grants write-back from source flags and reports invalid sessions unavailable", () => {
    const { reports } = parseUbSession(JSON.stringify(syntheticSession({valid:false,write_back_enabled:true})));
    assert.equal(reports.find(r=>r.capabilityId==="ub.session.import").state,"unavailable");
    assert.equal(reports.find(r=>r.capabilityId==="ub.session.writeback").state,"unavailable");
  });
  it("rejects malformed collections and oversized inputs", () => {
    for (const key of ["assets","pads","midi_events"]) {
      assert.throws(()=>buildUbImportPlan(JSON.stringify(syntheticSession({[key]:{}}))),/collection/);
    }
    assert.throws(()=>buildUbImportPlan(JSON.stringify(syntheticSession({midi_events:Array(100001).fill(null)}))),/limit/);
    assert.throws(()=>parseUbSession(" ".repeat(32*1024*1024+1)),/size limit/);
  });
  it("rejects fractional bytes, unsafe timing and duplicate event IDs", () => {
    assert.throws(()=>buildUbImportPlan(JSON.stringify(syntheticSession({assets:[{id:"a1",bytes:1.5}]}))),/asset bytes/);
    const event=syntheticSession().midi_events[0];
    for(const tick of [0.5,Number.MAX_SAFE_INTEGER+1]) {
      assert.throws(()=>buildUbImportPlan(JSON.stringify(syntheticSession({midi_events:[{...event,tick}]}))),/invalid midi/);
    }
    assert.throws(()=>buildUbImportPlan(JSON.stringify(syntheticSession({midi_events:[event,event]}))),/duplicate midi/);
  });
});
