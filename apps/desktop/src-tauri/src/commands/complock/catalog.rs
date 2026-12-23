use super::{fetch, invalid};
use crate::errors::Error;
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::signature::{ED25519, UnparsedPublicKey};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, io::Write, path::Path};
use ts_rs::TS;

// Pin CompLock's Ed25519 public key independently of the downloaded catalog.
// https://deadlockconfig.com/docs/pack/public-key.txt
const COMPLOCK_PUBLIC_KEY_BASE64: &str = "H39tHmpMMh5GnB4Kg0EgEs2BAKlSdC2yOrdskMBzTsU=";

#[derive(Deserialize, Serialize, TS)]
#[ts(export)]
pub struct CompLockCatalog {
  pub game: String,
  pub revision: u32,
  pub base: Vec<CompLockItem>,
  pub option: Vec<CompLockItem>,
  pub est_scale: CompLockScale,
  #[serde(skip_serializing)]
  #[ts(skip)]
  pub files: BTreeMap<String, Package>,
  #[serde(skip_serializing)]
  #[ts(skip)]
  pub gameinfo: String,
  #[serde(default)]
  pub cached: bool,
}

#[derive(Deserialize, Serialize, TS)]
#[ts(export)]
pub struct CompLockScale {
  avg: f64,
  low: f64,
  n: u32,
}

#[derive(Deserialize, Serialize, TS)]
#[ts(export)]
pub struct CompLockFov {
  pub cvar: String,
  pub default: String,
  pub from: f64,
  pub to: f64,
  pub by: f64,
  src: String,
}

#[derive(Deserialize, Serialize, TS)]
#[ts(export)]
pub struct CompLockItem {
  pub id: String,
  title: String,
  text: String,
  group: Option<String>,
  warn: Option<String>,
  #[serde(default)]
  on: bool,
  avg: Option<String>,
  low: Option<String>,
  est_avg: Option<String>,
  est_low: Option<String>,
  before: Option<String>,
  after: Option<String>,
  pub fov: Option<CompLockFov>,
  #[serde(default)]
  pub choice: Vec<CompLockChoice>,
  #[serde(default)]
  pub gameinfo: BTreeMap<String, String>,
  pub pak: Option<String>,
  #[serde(default)]
  variants: BTreeMap<String, String>,
}

#[derive(Deserialize, Serialize, TS)]
#[ts(export)]
pub struct CompLockChoice {
  pub id: String,
  title: String,
  avg: Option<String>,
  low: Option<String>,
  #[serde(default)]
  pub default: bool,
  flag: Option<String>,
  pub pak: Option<String>,
  #[serde(default)]
  pub gameinfo: BTreeMap<String, String>,
  #[serde(default)]
  pub gameinfo_off: BTreeMap<String, String>,
  clip: Option<CompLockClip>,
}

#[derive(Deserialize, Serialize, TS)]
#[ts(export)]
pub struct CompLockClip {
  poster: String,
}

#[derive(Deserialize)]
pub struct Package {
  pub parts: Vec<Part>,
}

#[derive(Deserialize)]
pub struct Part {
  pub size: u32,
  pub csize: u32,
  pub url: Pieces,
  pub sha256: String,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct CompLockData {
  pub catalog: CompLockCatalog,
  pub sizes: BTreeMap<String, u32>,
  pub hashes: BTreeMap<String, String>,
}

impl CompLockCatalog {
  pub fn item(&self, id: &str) -> Result<&CompLockItem, Error> {
    self
      .base
      .iter()
      .chain(&self.option)
      .find(|v| v.id == id)
      .ok_or_else(|| invalid("Unknown CompLock component"))
  }
  pub fn part(&self, id: &str) -> Result<&Part, Error> {
    match self.files.get(id).map(|p| p.parts.as_slice()) {
      Some([part])
        if part.size <= 256 * 1024 * 1024
          && part.csize <= 128 * 1024 * 1024
          && part.sha256.len() == 64
          && part
            .sha256
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
          && !part.url.paths().is_empty()
          && part
            .url
            .paths()
            .iter()
            .all(|url| url.starts_with("/dl/pack/") && !url.contains("..")) =>
      {
        Ok(part)
      }
      _ => Err(invalid("Unsupported CompLock package")),
    }
  }
  pub fn data(mut self) -> Result<CompLockData, Error> {
    let mut sizes = BTreeMap::new();
    let mut hashes = BTreeMap::new();
    let valid_id = |id: &str| {
      !id.is_empty()
        && id
          .bytes()
          .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    };
    let mut ids = std::collections::HashSet::new();
    let fov = self
      .item("gameinfo")?
      .fov
      .as_ref()
      .ok_or_else(|| invalid("Missing CompLock FOV range"))?;
    if fov.by <= 0.0 || fov.from > fov.to {
      return Err(invalid("Invalid CompLock FOV range"));
    }
    for item in self.base.iter_mut().chain(&mut self.option) {
      if !valid_id(&item.id) || !ids.insert(&item.id) {
        return Err(invalid("Invalid CompLock component id"));
      }
      let mut choices = std::collections::HashSet::new();
      for choice in &mut item.choice {
        if !valid_id(&choice.id) || !choices.insert(&choice.id) {
          return Err(invalid("Invalid CompLock choice id"));
        }
        if let Some(flag) = &choice.flag {
          choice.pak = Some(
            item
              .variants
              .get(flag)
              .ok_or_else(|| invalid("Missing CompLock variant"))?
              .clone(),
          );
        }
      }
    }
    for item in self.base.iter().chain(&self.option) {
      for pak in item
        .pak
        .iter()
        .chain(item.choice.iter().filter_map(|choice| choice.pak.as_ref()))
      {
        self.part(pak)?;
      }
    }
    for key in self.files.keys() {
      let part = self.part(key)?;
      sizes.insert(key.clone(), part.csize);
      hashes.insert(key.clone(), part.sha256.clone());
    }
    Ok(CompLockData {
      catalog: self,
      sizes,
      hashes,
    })
  }
}

fn verify(bytes: &[u8], sig: &[u8]) -> Result<CompLockCatalog, Error> {
  let key = STANDARD
    .decode(COMPLOCK_PUBLIC_KEY_BASE64)
    .map_err(|_| invalid("Invalid CompLock key"))?;
  let signature = STANDARD
    .decode(sig.trim_ascii())
    .map_err(|_| invalid("Invalid CompLock signature"))?;
  UnparsedPublicKey::new(&ED25519, key)
    .verify(bytes, &signature)
    .map_err(|_| invalid("CompLock signature verification failed"))?;
  serde_json::from_slice(bytes).map_err(|e| invalid(&format!("Unsupported CompLock catalog: {e}")))
}

pub fn read(path: &Path) -> Result<CompLockCatalog, Error> {
  let bytes = fs::read(path)?;
  const SIGNATURE_BASE64_LEN: usize = 88;
  let (sig, json) = bytes
    .split_at_checked(SIGNATURE_BASE64_LEN)
    .ok_or_else(|| invalid("Incomplete CompLock cache"))?;
  let mut pack = verify(json, sig)?;
  pack.cached = true;
  Ok(pack)
}

pub async fn refresh(path: &Path) -> Result<CompLockData, Error> {
  let (bytes, sig) = tokio::try_join!(
    fetch("/docs/pack/pack-data.json", 2 * 1024 * 1024),
    fetch("/docs/pack/pack-data.json.sig", 128)
  )?;
  let pack = verify(&bytes, &sig)?.data()?;
  let dir = path
    .parent()
    .ok_or_else(|| invalid("Missing CompLock cache directory"))?;
  fs::create_dir_all(dir)?;
  let mut file = tempfile::NamedTempFile::new_in(dir)?;
  file.write_all(sig.trim_ascii())?;
  file.write_all(&bytes)?;
  file.persist(path).map_err(|e| e.error)?;
  Ok(pack)
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Pieces {
  One(String),
  Many(Vec<String>),
}
impl Pieces {
  pub fn paths(&self) -> &[String] {
    match self {
      Self::One(path) => std::slice::from_ref(path),
      Self::Many(paths) => paths,
    }
  }
}
