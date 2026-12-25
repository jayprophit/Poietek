import type { Asset, PoietekProject, Track } from "../domain/types";
import { createBlankProject } from "../domain/projectFactory";
import { validateProject } from "../domain/validate";
import { addAudioClip } from "./operations";
import { ProjectSession } from "./ProjectSession";
import type { ProjectRepository } from "./ProjectRepository";

export class UbImportError extends Error {}

export interface UbAssetDescriptor {
  id: string;
  bytes: number | null;
  required: boolean;
}

export interface UbPadPlan {
  id: string;
  index: number;
  midiNote: number | null;
  programId: string | null;
  assetId: string | null;
  level: number | null;
  pan: number | null;
}

export interface UbMidiEventPlan {
  id: string;
  trackId: string | null;
  channel: number;
  note: number;
  velocity: number;
  tick: number;
  durationTicks: number;
}

export interface UbImportPlan {
  schema: string;
  bridgeVersion: string;
  sessionId: string;
  sourceSchema: string;
  tempoBpm: number;
  tracks: { id: string; name: string; kind: string }[];
  assets: UbAssetDescriptor[];
  pads: UbPadPlan[];
  midiEvents: UbMidiEventPlan[];
  writeBackAllowed: boolean;
  planDigestSha256: string;
}

export interface UbImportOptions {
  resolveAsset?: (descriptor: UbAssetDescriptor) => Asset | null | undefined;
  verifyAsset?: (asset: Asset) => boolean;
  sampleRate?: PoietekProject["settings"]["sampleRate"];
}

function mapTrackType(kind: string): Track["type"] {
  const k = kind.toLowerCase();
  if (k.includes("audio")) return "audio";
  if (k.includes("midi")) return "midi";
  if (k.includes("video")) return "video";
  return "instrument";
}

function emptyTrack(id: string, name: string, kind: string, order: number): Track {
  return {
    id, type: mapTrackType(kind), name, order, color: null, clips: [],
    mixer: { gainDb: 0, pan: 0, mute: false, solo: false },
  };
}

export function applyUbImportPlan(plan: UbImportPlan, options: UbImportOptions = {}): PoietekProject {
  if (!plan || plan.schema !== "poietek.ub-import-plan/v1") throw new UbImportError("UbImportError: unsupported import-plan schema");
  if (plan.writeBackAllowed !== false) throw new UbImportError("UbImportError: write-back must remain disabled for UB imports");
  if (typeof plan.sessionId !== "string" || !plan.sessionId) throw new UbImportError("UbImportError: sessionId required");
  if (!Number.isFinite(plan.tempoBpm) || plan.tempoBpm < 20 || plan.tempoBpm > 300) throw new UbImportError("UbImportError: invalid tempo");
  if (!Array.isArray(plan.tracks) || !Array.isArray(plan.assets) || !Array.isArray(plan.pads) || !Array.isArray(plan.midiEvents)) {
    throw new UbImportError("UbImportError: malformed plan collections");
  }
  if (plan.tracks.length > 10000 || plan.assets.length > 100000 || plan.pads.length > 100000 || plan.midiEvents.length > 100000) throw new UbImportError("UbImportError: collection limit exceeded");
  if (typeof plan.planDigestSha256 !== "string" || !/^[a-f0-9]{64}$/.test(plan.planDigestSha256)) throw new UbImportError("UbImportError: malformed plan digest");
  let project = createBlankProject(`UB Import — ${plan.sessionId}`, options.sampleRate ?? 48000);
  project = { ...project, tempoMap: [{ tick: 0, bpm: plan.tempoBpm }], tracks: [] };

  const trackIds = new Set<string>();
  for (const [order, t] of plan.tracks.entries()) {
    if (!t || typeof t.id !== "string" || !t.id || trackIds.has(t.id)) throw new UbImportError("UbImportError: invalid or duplicate track id");
    trackIds.add(t.id);
    project.tracks.push(emptyTrack(t.id, t.name || t.id, t.kind || "unknown", order));
  }

  const resolved = new Map<string, Asset>();
  const descriptorIds = new Set<string>();
  for (const desc of plan.assets) {
    if (!desc || typeof desc.id !== "string" || !desc.id || descriptorIds.has(desc.id)) throw new UbImportError("UbImportError: invalid or duplicate asset descriptor");
    descriptorIds.add(desc.id);
    if (typeof desc.required !== "boolean" || (desc.bytes !== null && (!Number.isSafeInteger(desc.bytes) || desc.bytes < 0))) throw new UbImportError("UbImportError: invalid asset descriptor metadata");
    const asset = options.resolveAsset ? options.resolveAsset(desc) : null;
    if (!asset) {
      if (desc.required) throw new UbImportError(`UbImportError: required asset unresolved: ${desc.id}`);
      continue;
    }
    if (asset.id !== desc.id) throw new UbImportError("UbImportError: resolved asset id mismatch");
    if (!asset.contentHash || typeof asset.contentHash !== "string") throw new UbImportError("UbImportError: resolved asset requires contentHash");
    if (desc.bytes !== null && asset.byteLength !== desc.bytes) throw new UbImportError("UbImportError: asset byteLength mismatch");
    if (options.verifyAsset && options.verifyAsset(asset) !== true) throw new UbImportError("UbImportError: asset verification failed");
    resolved.set(desc.id, asset);
    project.assets.push(asset);
  }

  const eventIds = new Set<string>();
  for (const ev of plan.midiEvents) {
    if (!ev || typeof ev.id !== "string" || !ev.id || eventIds.has(ev.id) || (ev.trackId !== null && !trackIds.has(ev.trackId)) || !Number.isInteger(ev.channel) || ev.channel < 1 || ev.channel > 16 || !Number.isInteger(ev.note) || ev.note < 0 || ev.note > 127 || !Number.isInteger(ev.velocity) || ev.velocity < 0 || ev.velocity > 127 || !Number.isSafeInteger(ev.tick) || ev.tick < 0 || !Number.isSafeInteger(ev.durationTicks) || ev.durationTicks < 0) throw new UbImportError("UbImportError: invalid or duplicate MIDI event");
    eventIds.add(ev.id);
  }
  const padIndices = new Set<number>();
  for (const pad of plan.pads) {
    if (!pad || !Number.isSafeInteger(pad.index) || pad.index < 0 || padIndices.has(pad.index) || !Number.isSafeInteger(pad.index * project.settings.ppq)) throw new UbImportError("UbImportError: invalid or duplicate pad index");
    padIndices.add(pad.index);
  }
  // Place pad audio references on an audio track; canonical project schema currently
  // has audio clips only, so MIDI events/pad mappings are preserved in extensions below.
  const padsWithAsset = plan.pads.filter(p => p.assetId !== null);
  if (padsWithAsset.length) {
    let audioTrack = project.tracks.find(t => t.type === "audio");
    if (!audioTrack) {
      audioTrack = emptyTrack("ub-pad-track", "Universal Bridge Pads", "audio", project.tracks.length);
      project.tracks.push(audioTrack);
    }
    for (const pad of padsWithAsset) {
      if (!Number.isInteger(pad.index) || pad.index < 0) throw new UbImportError("UbImportError: invalid pad index");
      const asset = resolved.get(pad.assetId as string);
      if (!asset) throw new UbImportError(`UbImportError: pad references unresolved asset ${pad.assetId}`);
      if (asset.durationSeconds === null || !Number.isFinite(asset.durationSeconds) || asset.durationSeconds <= 0) {
        throw new UbImportError(`UbImportError: audio asset ${asset.id} requires positive durationSeconds`);
      }
      project = addAudioClip({
        project, trackId: audioTrack.id, asset,
        startTick: pad.index * project.settings.ppq,
      });
      audioTrack = project.tracks.find(t => t.id === audioTrack!.id)!;
    }
  }

  project.extensions = {
    ...project.extensions,
    universalBridge: {
      bridgeVersion: plan.bridgeVersion,
      sessionId: plan.sessionId,
      sourceSchema: plan.sourceSchema,
      planDigestSha256: plan.planDigestSha256,
      writeBackAllowed: false,
      pads: structuredClone(plan.pads),
      midiEvents: structuredClone(plan.midiEvents),
      trackIds: plan.tracks.map(t => t.id),
      limitations: [
        "Audio pad references are placed as audio clips when resolved by the caller.",
        "MIDI events are preserved in extensions; native MIDI clip editing is not yet connected.",
      ],
    },
  };
  const issues = validateProject(project);
  if (issues.length) throw new UbImportError(`UbImportError: project validation failed: ${issues.join(" | ")}`);
  return project;
}

export async function importUbSessionIntoSession(input: {
  session: ProjectSession;
  plan: UbImportPlan;
  options?: UbImportOptions;
}): Promise<PoietekProject> {
  // Build and validate before mutation so failures cannot partially alter the session.
  const project = applyUbImportPlan(input.plan, input.options);
  return input.session.mutate(() => project);
}

export async function createUbImportedSession(input: {
  plan: UbImportPlan;
  repository: ProjectRepository;
  options?: UbImportOptions;
}): Promise<ProjectSession> {
  const project = applyUbImportPlan(input.plan, input.options);
  const session = new ProjectSession(createBlankProject(), input.repository);
  await session.mutate(() => project);
  return session;
}
