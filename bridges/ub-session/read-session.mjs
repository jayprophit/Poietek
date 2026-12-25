/**
 * Universal-Bridge session reader (P8, Poietek <-> Universal-Bridge).
 *
 * Reads UB session/profile JSON produced by the C++ bridge and maps it to
 * Poietek CapabilityReport observations. Reports describe observed state;
 * they never promise an operation will succeed. Historical absolute paths
 * inside UB evidence are never treated as live locations.
 */

export const UB_SESSION_BRIDGE_VERSION = "1.0.0";

function report(capabilityId, state, metadata = {}, reasonCode = null, message = null) {
  return {
    capabilityId,
    state,
    source: "provider",
    implementationId: "universal-bridge",
    observedAt: new Date().toISOString(),
    reasonCode,
    message,
    retryable: state !== "available",
    requiredConsentScope: null,
    metadata,
  };
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseUbSession(text) {
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > 32 * 1024 * 1024) throw new Error("ub-session: invalid input or size limit exceeded");
  let session;
  try {
    session = JSON.parse(text);
  } catch {
    throw new Error("ub-session: invalid JSON");
  }
  if (!isRecord(session)) throw new Error("ub-session: session must be an object");
  if (typeof session.session_id !== "string" || !session.session_id) {
    throw new Error("ub-session: missing session_id");
  }
  if (typeof session.schema !== "string" || !session.schema) {
    throw new Error("ub-session: missing schema");
  }
  if (!Array.isArray(session.tracks)) {
    throw new Error("ub-session: missing tracks array");
  }
  const reports = [
    report(
      "ub.session.import",
      session.valid === true ? "available" : "unavailable",
      {
        schema: session.schema,
        sessionId: session.session_id,
        trackCount: session.tracks.length,
        valid: session.valid === true,
        bridge: UB_SESSION_BRIDGE_VERSION,
      },
      session.valid === true ? null : "INVALID_SESSION",
      `Observed UB session ${session.session_id} (${session.tracks.length} tracks).`,
    ),
    report(
      "ub.session.writeback",
      "unavailable",
      { writeBackEnabled: false, sourceRequestsWriteBack: session.write_back_enabled === true },
      "WRITEBACK_DISABLED",
      "Poietek integration is read-only.",
    ),
  ];
  return { session, reports };
}

export function parseUbAdapter(text) {
  let profile;
  try {
    profile = JSON.parse(text);
  } catch {
    throw new Error("ub-adapter: invalid JSON");
  }
  if (!isRecord(profile)) throw new Error("ub-adapter: profile must be an object");
  const schemaVersion =
    profile.adapter_schema_version || profile.schema_version || null;
  if (!schemaVersion) throw new Error("ub-adapter: missing schema version");
  return report(
    "ub.device.profile",
    "available",
    {
      schemaVersion,
      name: profile.name || profile.id || null,
      bridge: UB_SESSION_BRIDGE_VERSION,
    },
    null,
    `Observed UB adapter profile schema ${schemaVersion}.`,
  );
}

export async function readUbSessionFile(path, readFile) {
  const text = await readFile(path, "utf8");
  return parseUbSession(text);
}

export async function readUbAdapterFile(path, readFile) {
  const text = await readFile(path, "utf8");
  return parseUbAdapter(text);
}

// ---------------------------------------------------------------------------
// Import-plan preparation (P8 integration enhancement)
// Converts a validated UB session into a path-redacted, schema-checked import
// plan. It never enables write-back and never treats UB source paths as live.
import { createHash } from "node:crypto";

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function buildUbImportPlan(text) {
  const { session, reports } = parseUbSession(text);
  if (session.valid !== true) throw new Error("ub-session: session is not marked valid");
  const tempo = session.tempo_bpm === undefined ? 120 : session.tempo_bpm;
  if (!isFiniteNumber(tempo) || tempo < 20 || tempo > 300) {
    throw new Error("ub-session: tempo_bpm outside supported range 20..300");
  }
  if (!Array.isArray(session.tracks)) throw new Error("ub-session: missing tracks array");
  for (const [key, limit] of Object.entries({tracks: 10000, assets: 100000, pads: 100000, midi_events: 100000})) {
    if (session[key] === undefined && key !== "tracks") continue;
    if (!Array.isArray(session[key]) || session[key].length > limit) throw new Error(`ub-session: invalid ${key} collection or limit exceeded`);
  }
  const tracks = [];
  const trackIds = new Set();
  for (const [index, track] of session.tracks.entries()) {
    if (!isRecord(track) || typeof track.id !== "string" || !track.id) {
      throw new Error(`ub-session: invalid track at index ${index}`);
    }
    if (trackIds.has(track.id)) throw new Error(`ub-session: duplicate track id ${track.id}`);
    trackIds.add(track.id);
    tracks.push({
      id: track.id,
      name: typeof track.name === "string" && track.name ? track.name : track.id,
      kind: typeof track.kind === "string" && track.kind ? track.kind : "unknown",
    });
  }
  const assets = [];
  const assetIds = new Set();
  for (const [index, asset] of (Array.isArray(session.assets) ? session.assets : []).entries()) {
    if (!isRecord(asset) || typeof asset.id !== "string" || !asset.id) {
      throw new Error(`ub-session: invalid asset at index ${index}`);
    }
    if (assetIds.has(asset.id)) throw new Error(`ub-session: duplicate asset id ${asset.id}`);
    assetIds.add(asset.id);
    if (asset.bytes !== undefined && (!Number.isSafeInteger(asset.bytes) || asset.bytes < 0)) {
      throw new Error(`ub-session: invalid asset bytes for ${asset.id}`);
    }
    // source_path is intentionally omitted: it is historical evidence, never a live path.
    assets.push({ id: asset.id, bytes: asset.bytes ?? null, required: asset.required === true });
  }
  const pads = [];
  const padIndices = new Set();
  for (const [index, pad] of (Array.isArray(session.pads) ? session.pads : []).entries()) {
    if (!isRecord(pad) || !Number.isInteger(pad.index) || pad.index < 0) {
      throw new Error(`ub-session: invalid pad at index ${index}`);
    }
    if (padIndices.has(pad.index)) throw new Error(`ub-session: duplicate pad index ${pad.index}`);
    padIndices.add(pad.index);
    if (pad.asset_id !== null && pad.asset_id !== undefined && !assetIds.has(pad.asset_id)) {
      throw new Error(`ub-session: pad references unknown asset ${pad.asset_id}`);
    }
    pads.push({
      id: typeof pad.id === "string" && pad.id ? pad.id : `pad-${pad.index}`,
      index: pad.index,
      midiNote: Number.isInteger(pad.midi_note) ? pad.midi_note : null,
      programId: typeof pad.program_id === "string" ? pad.program_id : null,
      assetId: typeof pad.asset_id === "string" ? pad.asset_id : null,
      level: isFiniteNumber(pad.level) ? pad.level : null,
      pan: isFiniteNumber(pad.pan) ? pad.pan : null,
    });
  }
  const midiEvents = [];
  const eventIds = new Set();
  for (const [index, ev] of (Array.isArray(session.midi_events) ? session.midi_events : []).entries()) {
    if (!isRecord(ev) || !Number.isInteger(ev.channel) || ev.channel < 1 || ev.channel > 16 ||
        !Number.isInteger(ev.note) || ev.note < 0 || ev.note > 127 ||
        !Number.isInteger(ev.velocity) || ev.velocity < 0 || ev.velocity > 127 ||
        !Number.isSafeInteger(ev.tick) || ev.tick < 0 ||
        !Number.isSafeInteger(ev.duration_ticks) || ev.duration_ticks < 0) {
      throw new Error(`ub-session: invalid midi event at index ${index}`);
    }
    if (ev.track_id !== undefined && !trackIds.has(ev.track_id)) {
      throw new Error(`ub-session: midi event references unknown track ${ev.track_id}`);
    }
    const id = typeof ev.id === "string" && ev.id ? ev.id : `ev-${index}`;
    if (eventIds.has(id)) throw new Error("ub-session: duplicate midi event id");
    eventIds.add(id);
    midiEvents.push({
      id,
      trackId: ev.track_id ?? null,
      channel: ev.channel, note: ev.note, velocity: ev.velocity,
      tick: ev.tick, durationTicks: ev.duration_ticks,
    });
  }
  if (midiEvents.length > 100000) throw new Error("ub-session: midi event limit exceeded");
  const body = {
    schema: "poietek.ub-import-plan/v1",
    bridgeVersion: UB_SESSION_BRIDGE_VERSION,
    sessionId: session.session_id,
    sourceSchema: session.schema,
    tempoBpm: tempo,
    tracks,
    assets,
    pads,
    midiEvents,
    writeBackAllowed: false,
    sourcePathRedacted: true,
    warnings: [
      "Universal Bridge session import is read-only in Poietek; no DAW project write-back is enabled.",
      "Historical source paths were removed and are not live file locations.",
    ],
  };
  body.planDigestSha256 = createHash("sha256").update(canonicalJson(body)).digest("hex");
  return { plan: body, reports };
}
