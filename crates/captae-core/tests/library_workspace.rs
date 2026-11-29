//! Optional real-media acceptance test. No user library or network is touched.
#![cfg(feature = "desktop")]
use captae_core::{ffmpeg, library_tools as tools, subtitle::Cue, Core, Options, Paths};
use std::{fs, path::PathBuf};
use tokio_util::sync::CancellationToken;
#[tokio::test]
#[ignore = "Set TRACEFLOW_MEDIA_FIXTURE and TRACEFLOW_FFMPEG to run with real local media"]
async fn real_media_relink_search_clip_and_package() {
    let source = PathBuf::from(std::env::var("TRACEFLOW_MEDIA_FIXTURE").expect("fixture path"));
    let ff = std::env::var("TRACEFLOW_FFMPEG").expect("ffmpeg path");
    let dir = tempfile::tempdir().unwrap();
    let original = dir.path().join("original.mp4");
    fs::copy(&source, &original).unwrap();
    let core = Core::open(Options {
        paths: Paths::portable(&dir.path().join("data")),
        sidecar_dir: None,
        restore: false,
    })
    .await
    .unwrap();
    core.patch_settings(
        &serde_json::json!({"ffmpegPath":ff,"autoUpdate":false,"autoOrganize":false}),
    )
    .unwrap();
    let id = core
        .import_file(&original, None, Some("Workspace fixture".into()))
        .await
        .unwrap();
    let token = CancellationToken::new();
    let a = core.lib.get(id).unwrap().unwrap();
    assert!(a.duration.unwrap() > 20.0);
    assert!(a.thumb.as_ref().unwrap().exists());
    tools::save_document(
        &core.lib,
        id,
        tools::Document {
            note: "Acceptance note".into(),
            clips: vec![tools::Clip {
                id: "test".into(),
                label: "Pricing".into(),
                note: "use in intro".into(),
                start: 12.5,
                end: 15.5,
            }],
            ..Default::default()
        },
    )
    .unwrap();
    core.lib
        .cache_set(
            id,
            "search_cues",
            &serde_json::to_string(&vec![Cue {
                start: 12.5,
                end: 15.5,
                text: "Pricing example".into(),
            }])
            .unwrap(),
        )
        .unwrap();
    tools::fingerprint(&core.lib, &a, &token).unwrap();
    let moved = dir.path().join("moved");
    fs::create_dir(&moved).unwrap();
    let new = moved.join("renamed.mp4");
    fs::rename(&original, &new).unwrap();
    let scan = tools::scan_relinks(&core.lib, &moved, &token).unwrap();
    assert_eq!(scan.matches.len(), 1);
    let linked = tools::commit_relink(&core, &scan.matches[0].candidates[0], false, &token)
        .await
        .unwrap();
    assert!(linked.exists);
    assert_eq!(
        tools::document(&core.lib, id).unwrap().note,
        "Acceptance note"
    );
    let hits = tools::search(&core, "Pricing", false).await.unwrap();
    assert_eq!(hits.hits[0].start, 12.5);
    let copy = dir.path().join("same-work.mp4");
    fs::copy(&new, &copy).unwrap();
    let second = core.import_file(&copy, None, None).await.unwrap();
    let groups = tools::duplicates(&core.lib, &token).unwrap();
    assert!(groups.iter().any(|g| g.kind == "exact"
        && g.assets.iter().any(|a| a.id == id)
        && g.assets.iter().any(|a| a.id == second)));
    let clip = ffmpeg::trim(
        &core.toolbox(),
        &new,
        &ffmpeg::TrimOpts {
            start: 12.5,
            end: 15.5,
            precise: true,
            ..Default::default()
        },
        None,
        vec![],
        |_| {},
    )
    .await
    .unwrap();
    let p = ffmpeg::probe(&core.toolbox(), &clip).await.unwrap();
    assert!((p.duration.unwrap() - 3.0).abs() < 0.1);
    let clip_id = core.import_file(&clip, Some(id), None).await.unwrap();
    assert!(core.lib.get(clip_id).unwrap().unwrap().exists);
    let out = dir.path().join("package.zip");
    let result = tools::export_package(&core.lib, &[id, clip_id], &out, &token).unwrap();
    assert_eq!(result.exported, 2);
    assert!(new.exists() && copy.exists() && clip.exists());
    let zip = zip::ZipArchive::new(fs::File::open(out).unwrap()).unwrap();
    assert!(zip.file_names().any(|n| n == format!("notes/{id}.json")));
    assert!(zip.file_names().any(|n| n == format!("subtitles/{id}.srt")));
    assert!(zip.file_names().any(|n| n == format!("covers/{id}.jpg")));
}
