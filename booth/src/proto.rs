//! Control messages for the studio socket.
//!
//! Audio is not JSON. A client sends raw little-endian `i16` mono PCM at 48 kHz.
//! The engine forwards it to everyone else as:
//! `b"B1" | id_len:u8 | id | name_len:u8 | name | pcm`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ClientMsg {
    Hello { name: String, role: String },
    Rec { on: bool },
    Name { name: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ServerMsg {
    Welcome {
        id: String,
        role: String,
        peers: Vec<PeerInfo>,
        recording: bool,
        sid: String,
    },
    Join {
        id: String,
        name: String,
        role: String,
    },
    Leave { id: String },
    Name { id: String, name: String },
    Role { id: String, role: String },
    Rec { on: bool, sid: String },
    Err { m: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerInfo {
    pub id: String,
    pub name: String,
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackInfo {
    pub id: String,
    pub name: String,
    pub role: String,
    pub file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionInfo {
    pub id: String,
    pub started_unix_ms: u64,
    pub duration_ms: u64,
    pub sample_rate: u32,
    pub live: bool,
    pub tracks: Vec<TrackInfo>,
}

pub const SAMPLE_RATE: u32 = 48_000;
pub const MAX_PEERS: usize = 8;

pub fn clean_name(raw: &str) -> String {
    let trimmed: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .take(32)
        .collect();
    let trimmed = trimmed.trim();
    if trimmed.is_empty() {
        "Guest".to_owned()
    } else {
        trimmed.to_owned()
    }
}

pub fn clean_role(raw: &str) -> String {
    if raw == "host" { "host" } else { "guest" }.to_owned()
}
