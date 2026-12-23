mod catalog;
mod engine;
pub use engine::*;

use crate::{
  app_runtime::AppHandle,
  errors::Error,
  mod_manager::vpk_manifest::ProfileVpkManifest,
  staged_files::{self, Stager},
};
use catalog::{CompLockCatalog, CompLockData};
use sha2::{Digest, Sha256};
use std::{
  fs,
  io::{Read, Write},
  path::PathBuf,
  sync::Mutex,
  time::Duration,
};
use tokio_util::sync::CancellationToken;

fn invalid(message: &str) -> Error {
  Error::InvalidInput(message.to_owned())
}

fn cache(app: &AppHandle) -> Result<PathBuf, Error> {
  Ok(
    crate::runtime_environment::app_local_data_dir(app)
      .map_err(Error::Tauri)?
      .join("complock.pack"),
  )
}

fn load(app: &AppHandle, revision: u32) -> Result<CompLockCatalog, Error> {
  let pack = catalog::read(&cache(app)?)?;
  if pack.revision != revision {
    return Err(invalid("CompLock changed. Refresh the catalog."));
  }
  Ok(pack)
}

async fn fetch(path: &str, limit: usize) -> Result<Vec<u8>, Error> {
  let network = |e: reqwest::Error| Error::BackgroundTaskFailed(e.to_string());
  let mut response = reqwest::Client::builder()
    .redirect(reqwest::redirect::Policy::none())
    .timeout(Duration::from_secs(90))
    .build()
    .map_err(network)?
    .get(format!("https://deadlockconfig.com{path}"))
    .send()
    .await
    .map_err(network)?;
  if !response.status().is_success() {
    return Err(invalid("CompLock download failed"));
  }
  let mut bytes = Vec::new();
  while let Some(chunk) = response.chunk().await.map_err(network)? {
    if bytes.len() + chunk.len() > limit {
      return Err(invalid("CompLock download exceeds size limit"));
    }
    bytes.extend_from_slice(&chunk);
  }
  Ok(bytes)
}

#[tauri::command]
pub async fn complock_catalog(app_handle: AppHandle) -> Result<CompLockData, Error> {
  let path = cache(&app_handle)?;
  catalog::refresh(&path).await.or_else(|error| {
    catalog::read(&path)
      .and_then(CompLockCatalog::data)
      .map_err(|_| error)
  })
}

static DOWNLOAD: Mutex<Option<(String, CancellationToken)>> = Mutex::new(None);

struct ActiveDownload;

impl Drop for ActiveDownload {
  fn drop(&mut self) {
    if let Ok(mut active) = DOWNLOAD.lock() {
      active.take();
    }
  }
}

#[tauri::command]
pub fn complock_cancel(request_id: String) {
  if let Ok(guard) = DOWNLOAD.lock()
    && let Some((id, token)) = guard.as_ref()
    && *id == request_id
  {
    token.cancel()
  }
}

#[tauri::command]
pub async fn complock_stage(
  app_handle: AppHandle,
  revision: u32,
  pak: String,
  request_id: String,
) -> Result<String, Error> {
  let pack = load(&app_handle, revision)?;
  let part = pack.part(&pak)?;
  let token = CancellationToken::new();
  {
    let mut active = DOWNLOAD
      .lock()
      .map_err(|_| invalid("CompLock is unavailable"))?;
    if active.is_some() {
      return Err(invalid("A CompLock download is already running"));
    }
    *active = Some((request_id, token.clone()));
  }
  let _active = ActiveDownload;
  let bytes = tokio::select! {
    _ = token.cancelled() => return Err(invalid("CompLock download canceled")),
    bytes = download(part) => bytes?,
  };
  let dir = tempfile::tempdir()?;
  let path = dir.path().join("component.vpk");
  fs::File::create(&path)?.write_all(&bytes)?;
  let _ = dir.keep();
  staged_files::remember(Stager::Source, &path);
  Ok(path.to_string_lossy().into_owned())
}

async fn download(part: &catalog::Part) -> Result<Vec<u8>, Error> {
  let mut stream = Vec::new();
  for path in part.url.paths() {
    stream.extend(fetch(path, part.csize as usize - stream.len()).await?);
  }
  unpack(part, &stream)
}

fn unpack(part: &catalog::Part, stream: &[u8]) -> Result<Vec<u8>, Error> {
  let mut bytes = Vec::new();
  flate2::read::DeflateDecoder::new(stream)
    .take(u64::from(part.size) + 1)
    .read_to_end(&mut bytes)?;
  if stream.len() != part.csize as usize
    || bytes.len() != part.size as usize
    || format!("{:x}", Sha256::digest(&bytes)) != part.sha256
  {
    return Err(invalid("CompLock file verification failed"));
  }
  Ok(bytes)
}

#[tauri::command]
pub async fn complock_external(
  app_handle: AppHandle,
  revision: u32,
  profile_folder: Option<String>,
) -> Result<Vec<String>, Error> {
  let pack = load(&app_handle, revision)?;
  let base = super::state::MANAGER
    .lock()
    .map_err(|_| invalid("Mod manager unavailable"))?
    .get_addons_path(profile_folder.as_deref())?;
  tokio::task::spawn_blocking(move || {
    let manifest = ProfileVpkManifest::load(base.path())?;
    let owned: std::collections::HashSet<_> = manifest
      .mods
      .values()
      .flat_map(|entry| entry.file_paths(&base))
      .collect();
    let mut found = Vec::new();
    for (_, dir) in base.existing_shards() {
      for file in fs::read_dir(dir)? {
        let file = file?;
        if !file.file_type()?.is_file()
          || owned.contains(&file.path())
          || !file.file_name().to_string_lossy().ends_with(".vpk")
        {
          continue;
        }
        let size = file.metadata()?.len();
        let mut candidates = pack
          .files
          .values()
          .flat_map(|p| &p.parts)
          .filter(|p| u64::from(p.size) == size)
          .peekable();
        if candidates.peek().is_none() {
          continue;
        }
        let mut hash = Sha256::new();
        std::io::copy(&mut fs::File::open(file.path())?, &mut hash)?;
        let digest = format!("{:x}", hash.finalize());
        if candidates.any(|p| p.sha256 == digest) {
          found.push(file.file_name().to_string_lossy().into_owned())
        }
      }
    }
    Ok(found)
  })
  .await
  .map_err(|e| Error::BackgroundTaskFailed(e.to_string()))?
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn late_cancel_leaves_the_next_download_running() {
    let token = CancellationToken::new();
    *DOWNLOAD.lock().unwrap() = Some(("new".into(), token.clone()));
    let _active = ActiveDownload;
    complock_cancel("old".into());
    assert!(!token.is_cancelled());
    complock_cancel("new".into());
    assert!(token.is_cancelled());
  }

  #[test]
  fn verify_inflated_bytes_before_staging() {
    let mut encoder =
      flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(b"vpk").unwrap();
    let bytes = encoder.finish().unwrap();
    let mut part = catalog::Part {
      url: catalog::Pieces::Many(vec![]),
      size: 3,
      csize: bytes.len() as u32,
      sha256: format!("{:x}", Sha256::digest(b"vpk")),
    };
    assert_eq!(unpack(&part, &bytes).unwrap(), b"vpk");
    part.size = 2;
    assert!(unpack(&part, &bytes).is_err());
    part.size = 3;
    part.sha256.clear();
    assert!(unpack(&part, &bytes).is_err());
  }
}
