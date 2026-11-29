# TraceFlow authorised feature rollout

The user approved all six items and multi-file/core changes on 2026-11-29, with automatic download recovery first. Source and signed GitHub updates may be pushed/published without another permission round. No feature authorises automatic removal of original media.

1. **Automatic download recovery — published (0.3.4).** Confirmed causes: only rate-limit failures were scheduled; browser failures crossed the native boundary as untyped strings; TikTok readiness polling was limited and mixed probing with transfer; retry counts were not persisted. Add bounded recovery, fresh page/extractor reads, explicit authentication/verification stops, cancellation, durable browser checkpoints and tests. Publish this stage first.
2. **Relink moved files — implemented for 0.4.0.** User chooses a file/folder; verify identity before changing registered paths. Preserve tags, categories, notes and original files. Support a batch scan with a review list.
3. **Duplicate detection — implemented for 0.4.0.** Exact file hashes plus source/work identity. Group candidates and recommend the higher-quality copy; no automatic deletion. Clearly distinguish exact duplicates from same-work variants.
4. **Video content search — implemented for 0.4.0.** Index timecoded subtitles/transcripts and make results jump to the matching video timestamp. Use the configured Codex/model service for semantic query expansion when requested, with lexical fallback and explicit indexing state for untranscribed videos.
5. **Notes and saved clips — implemented for 0.4.0.** Persistent notes and time ranges with labels/use cases; jump back to the source video and export selected ranges via existing trim infrastructure.
6. **Material package export — implemented for 0.4.0.** Export selected originals, cached covers, available subtitles, notes and source links together with a manifest. Skip/report missing files; avoid filename collisions and preserve source files.

Every stage needs targeted regression tests, desktop UI verification where applicable, strict translations, reviewable diffs and a signed release. Keep this file current so remaining approved work is carried across chat compaction.

0.4.0 acceptance: core regression 306 passed / 1 ignored; 7 workspace-specific tests; real local 30-second H.264 fixture tested through relink, duplicate detection, subtitle-time search, exact 3-second trim/import and ZIP export. Browser UI verified notes/clips, review safeguards, export and actual paused playback at 12.5 seconds; 900px layout checked. Signing/public-update verification is required before calling the release published.
