# Universal-Bridge licensing resolution — 2026-12-25

## Authority and scope

Jonathan Powell (repository owner) authorised Kai on 2026-12-25 to make licensing decisions for owner-owned repository code and to resolve LedgerLands and Universal-Bridge licensing boundaries, preserving third-party rights. This document resolves the licensing boundary for Universal-Bridge content absorbed into Poietek / Aetherius OS.

## Decision

- **Owner-original Universal-Bridge code, documentation and architecture material** is made available under **AGPL-3.0-or-later**, consistent with Poietek and Aetherius-OS, from the Stage 29 development branch forward.
- **Legacy CC0 v0.4.0-and-earlier rights are not revoked.** Previously granted CC0 rights remain as recorded in `licenses/LEGACY-LICENSING.md` and tag `v0.4.0-legacy-cc0`.
- **Third-party components keep their own licences**: zlib 1.3.2 (zlib License) and JSON for Modern C++ 3.12.0 (MIT), plus any future DAW/vendor SDKs. No third-party code is relicensed.
- **No SDK or EULA is created or approved by this decision**: `licenses/EULA.md` states no production EULA exists; `licenses/SDK-LICENSE.md` states no supported SDK grant exists. Commercial distribution still requires qualified legal review and an approved EULA where applicable.
- **Historical proprietary notice preserved**: the pre-Stage-29 repository LICENSE text is preserved verbatim in `licenses/UNIVERSAL-BRIDGE-HISTORICAL-PROPRIETARY-LICENSE.md` and in Universal-Bridge Git history.

## Technical boundary

Universal-Bridge integration into Poietek remains partial: the UB session import bridge (`bridges/ub-session/read-session.mjs`, `src/poietek/project/ubImport.ts`, tests) is on the Poietek integration branch; C++ hardware/MIDI core and physical hardware qualification remain outstanding tasks. Licensing resolution does not claim functional integration completion.

## Verification

- Decision authorised by owner via Stage 29 instruction.
- Third-party notices and legacy rights preserved in this directory.
- Deletion/merge of repositories remains gated by separately recorded merge authorisation and retirement gates.
