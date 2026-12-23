use super::{catalog::CompLockCatalog, invalid, load};
use crate::{
  app_runtime::AppHandle,
  commands::performance::with_write_context,
  errors::Error,
  mod_manager::perf_config::{
    formats, ops, store,
    types::{
      ConfigEntry, ImportFormat, PerfApplyRequest, PerfConfigDefinition, PerfConfigSource,
      PerfStatus,
    },
  },
};
use serde::Deserialize;
use ts_rs::TS;

#[derive(Deserialize, TS)]
#[ts(export)]
pub struct CompLockEngine {
  revision: u32,
  ratio: String,
  hud: String,
  options: Vec<String>,
}

fn request(pack: &CompLockCatalog, selection: CompLockEngine) -> Result<PerfApplyRequest, Error> {
  let base = pack.item("gameinfo")?;
  let fov = base
    .fov
    .as_ref()
    .ok_or_else(|| invalid("Missing CompLock FOV range"))?;
  let ratio = selection
    .ratio
    .parse::<f64>()
    .map_err(|_| invalid("Invalid aspect ratio"))?;
  let step = (ratio - fov.from) / fov.by;
  if selection.ratio != "0"
    && (!(fov.from..=fov.to).contains(&ratio) || (step - step.round()).abs() > 0.00001)
  {
    return Err(invalid("Unsupported aspect ratio"));
  }
  let parsed = formats::parse(&pack.gameinfo, ImportFormat::FullGameinfo);
  let (mut entries, _) = formats::collapse(&parsed.leaves);
  entries.retain(|e| {
    e.path
      .first()
      .is_some_and(|p| p.eq_ignore_ascii_case("ConVars"))
  });
  if entries.is_empty() || parsed.unreadable_lines != 0 {
    return Err(invalid("Cannot read CompLock engine settings"));
  }
  let mut changes = base.gameinfo.clone();
  changes.insert(fov.cvar.clone(), selection.ratio.clone());
  let mut off = Vec::new();
  if selection.hud != "none" {
    let hud = pack
      .item("hud")?
      .choice
      .iter()
      .find(|v| v.id == selection.hud)
      .ok_or_else(|| invalid("Unknown HUD variant"))?;
    changes.extend(hud.gameinfo.clone());
    off.extend(hud.gameinfo_off.keys());
  }
  for id in &selection.options {
    let item = pack.item(id)?;
    if item.gameinfo.is_empty() || id == "gameinfo" {
      return Err(invalid("Invalid engine option"));
    }
    changes.extend(item.gameinfo.clone());
  }
  for (key, value) in changes
    .into_iter()
    .map(|(k, v)| (k, Some(v)))
    .chain(off.into_iter().map(|k| (k.clone(), None)))
  {
    entries.retain(|entry| entry.path.len() != 2 || !entry.path[1].eq_ignore_ascii_case(&key));
    entries.push(ConfigEntry {
      path: vec!["ConVars".into(), key],
      value,
    });
  }
  let id = format!(
    "complock:{}:{}:{}:{}",
    pack.revision,
    selection.ratio,
    selection.hud,
    selection.options.join(".")
  );
  Ok(PerfApplyRequest {
    config_id: id.clone(),
    name: "CompLock".into(),
    source: PerfConfigSource::Inline {
      definition: PerfConfigDefinition {
        id,
        name: "CompLock".into(),
        entries,
        video_settings: vec![],
      },
    },
    overrides: vec![],
    include_engine_sections: false,
    write_video: false,
    video_variant: None,
  })
}

fn check_current(ctx: &ops::PerfContext, expected: Option<String>) -> Result<(), Error> {
  if store::load(ctx.app_data_dir).map(|d| d.applied_at) != expected {
    return Err(invalid(
      "Performance config changed. Review your selection again.",
    ));
  }
  Ok(())
}

#[tauri::command]
pub async fn complock_apply(
  app_handle: AppHandle,
  selection: CompLockEngine,
  expected: Option<String>,
  guard_permit: Option<String>,
) -> Result<PerfStatus, Error> {
  crate::game_guard::ensure_game_idle_locked("complock_apply", guard_permit.as_deref())?;
  let req = request(&load(&app_handle, selection.revision)?, selection)?;
  with_write_context(&app_handle, |ctx| {
    check_current(ctx, expected)?;
    Ok(ops::apply_complock(ctx, req)?.status)
  })
}

#[tauri::command]
pub async fn complock_restore(
  app_handle: AppHandle,
  expected: String,
  guard_permit: Option<String>,
) -> Result<PerfStatus, Error> {
  crate::game_guard::ensure_game_idle_locked("complock_restore", guard_permit.as_deref())?;
  with_write_context(&app_handle, |ctx| {
    check_current(ctx, Some(expected))?;
    ops::restore_complock(ctx)
  })
}

#[cfg(test)]
mod tests {
  use super::*;

  #[tokio::test]
  #[ignore = "Downloads the current signed CompLock catalog and all its VPKs"]
  async fn complock_live_catalog_and_download() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("pack");
    let data = super::super::catalog::refresh(&path).await.unwrap();
    let pack = super::super::catalog::read(&path).unwrap();
    let selected = CompLockEngine {
      revision: pack.revision,
      ratio: "2.15".into(),
      hud: "cumulative".into(),
      options: vec!["cloth".into()],
    };
    let config = request(&pack, selected).unwrap();
    use crate::mod_manager::perf_config::{
      gameinfo_path,
      patch::test_support::{CURRENT_STOCK, fixture, test_catalog},
    };
    let file = gameinfo_path(dir.path());
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    let original = fixture(CURRENT_STOCK);
    std::fs::write(&file, &original).unwrap();
    let ctx = ops::PerfContext {
      game_path: Some(dir.path()),
      app_data_dir: dir.path(),
      video_path: None,
      catalog: &test_catalog(),
      build_id: None,
    };
    let applied = ops::apply_complock(&ctx, config.clone()).unwrap();
    assert!(applied.status.in_sync);
    assert!(std::fs::read_to_string(&file).unwrap().contains("2.15"));
    ops::restore_complock(&ctx).unwrap();
    assert_eq!(std::fs::read_to_string(&file).unwrap(), original);
    let PerfConfigSource::Inline { definition } = config.source else {
      panic!("expected inline config")
    };
    assert!(
      definition
        .entries
        .iter()
        .all(|e| e.path[0].eq_ignore_ascii_case("ConVars"))
    );
    assert!(
      definition
        .entries
        .iter()
        .any(|e| e.path[1] == "cloth_update" && e.value.as_deref() == Some("false"))
    );
    for key in data.catalog.files.keys() {
      let part = data.catalog.part(key).unwrap();
      let bytes = super::super::download(part)
        .await
        .unwrap_or_else(|e| panic!("{key}: {e}"));
      assert!(bytes.starts_with(&0x55aa1234u32.to_le_bytes()), "{key}");
    }
    let mut tampered = std::fs::read(&path).unwrap();
    tampered[100] ^= 1;
    std::fs::write(&path, tampered).unwrap();
    assert!(super::super::catalog::read(&path).is_err());
  }
}
