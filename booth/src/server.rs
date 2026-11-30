//! Studio engine: one local room, live fan-out, one WAV per voice.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as AxPath, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use tokio::sync::{mpsc, Mutex};

use booth::proto::{
    clean_name, clean_role, ClientMsg, PeerInfo, ServerMsg, SessionInfo, TrackInfo, MAX_PEERS,
    SAMPLE_RATE,
};
use booth::wav::{self, WavWriter};

#[derive(Clone)]
struct AppState {
    studio: Arc<Mutex<Studio>>,
    data_dir: PathBuf,
}

struct Peer {
    name: String,
    role: String,
    tx: mpsc::UnboundedSender<Message>,
}

struct LiveTrack {
    name: String,
    role: String,
    wav: WavWriter,
}

struct Recording {
    id: String,
    started: Instant,
    started_unix_ms: u64,
    tracks: HashMap<String, LiveTrack>,
    dir: PathBuf,
}

struct Studio {
    next_id: u64,
    peers: HashMap<String, Peer>,
    host_id: Option<String>,
    recording: Option<Recording>,
}

impl Studio {
    fn new() -> Self {
        Self {
            next_id: 0,
            peers: HashMap::new(),
            host_id: None,
            recording: None,
        }
    }

    fn alloc_id(&mut self) -> String {
        self.next_id += 1;
        format!("p{:x}", self.next_id)
    }
}

pub async fn run() {
    let data_dir = PathBuf::from(
        std::env::var("BOOTH_DATA").unwrap_or_else(|_| "/workspace/booth-data".to_owned()),
    );
    let _ = std::fs::create_dir_all(&data_dir);
    recover_sessions(&data_dir);

    let state = AppState {
        studio: Arc::new(Mutex::new(Studio::new())),
        data_dir,
    };
    let app = Router::new()
        .route("/api/health", get(health))
        .route("/api/sessions", get(list_sessions))
        .route("/api/sessions/{id}/{file}", get(session_file))
        .route("/ws", get(ws))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind("0.0.0.0:8090")
        .await
        .expect("bind 8090");
    println!("booth engine listening on 0.0.0.0:8090");
    axum::serve(listener, app).await.expect("serve");
}

async fn health(State(st): State<AppState>) -> Json<serde_json::Value> {
    let studio = st.studio.lock().await;
    Json(serde_json::json!({
        "ok": true,
        "peers": studio.peers.len(),
        "recording": studio.recording.is_some(),
    }))
}

async fn list_sessions(State(st): State<AppState>) -> Json<Vec<SessionInfo>> {
    Json(read_sessions(&st.data_dir))
}

async fn session_file(
    State(st): State<AppState>,
    AxPath((id, file)): AxPath<(String, String)>,
) -> Response {
    if !safe_id(&id) || !safe_wav(&file) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let path = st.data_dir.join(&id).join(&file);
    match std::fs::read(&path) {
        Ok(bytes) => Response::builder()
            .header(header::CONTENT_TYPE, "audio/wav")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn ws(State(st): State<AppState>, upgrade: WebSocketUpgrade) -> impl IntoResponse {
    upgrade
        .max_message_size(256 * 1024)
        .max_frame_size(256 * 1024)
        .on_upgrade(move |socket| handle_socket(socket, st))
}

async fn handle_socket(socket: WebSocket, st: AppState) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
    tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if sink.send(msg).await.is_err() {
                break;
            }
        }
    });

    let hello = loop {
        match stream.next().await {
            Some(Ok(Message::Text(text))) => match serde_json::from_str::<ClientMsg>(&text) {
                Ok(ClientMsg::Hello { name, role }) => break (name, role),
                _ => {
                    let _ = send_json(&tx, &ServerMsg::Err { m: "say hello first".into() });
                    return;
                }
            },
            Some(Ok(Message::Ping(p))) => {
                let _ = tx.send(Message::Pong(p));
            }
            _ => return,
        }
    };

    let peer_id = {
        let mut studio = st.studio.lock().await;
        if studio.peers.len() >= MAX_PEERS {
            let _ = send_json(&tx, &ServerMsg::Err { m: "studio is full".into() });
            return;
        }
        let id = studio.alloc_id();
        let mut role = clean_role(&hello.1);
        if role == "host" && studio.host_id.is_some() {
            role = "guest".to_owned();
        }
        let name = clean_name(&hello.0);
        if role == "host" {
            studio.host_id = Some(id.clone());
        }
        let peers = peer_infos(&studio);
        let (recording, sid) = rec_flag(&studio);
        studio.peers.insert(
            id.clone(),
            Peer {
                name: name.clone(),
                role: role.clone(),
                tx: tx.clone(),
            },
        );
        if let Some(rec) = studio.recording.as_mut() {
            open_track(rec, &id, &name, &role, true);
        }
        let _ = send_json(
            &tx,
            &ServerMsg::Welcome {
                id: id.clone(),
                role: role.clone(),
                peers,
                recording,
                sid,
            },
        );
        broadcast(
            &studio,
            &id,
            &ServerMsg::Join {
                id: id.clone(),
                name,
                role,
            },
        );
        id
    };

    while let Some(msg) = stream.next().await {
        let Ok(msg) = msg else { break };
        match msg {
            Message::Text(text) => {
                let mut studio = st.studio.lock().await;
                handle_text(&mut studio, &st.data_dir, &peer_id, &text);
            }
            Message::Binary(bin) => {
                let mut studio = st.studio.lock().await;
                handle_audio(&mut studio, &peer_id, &bin);
            }
            Message::Ping(p) => {
                let _ = tx.send(Message::Pong(p));
            }
            Message::Pong(_) => {}
            Message::Close(_) => break,
        }
    }

    let mut studio = st.studio.lock().await;
    leave(&mut studio, &peer_id);
}

fn handle_text(studio: &mut Studio, data_dir: &Path, id: &str, text: &str) {
    let Ok(msg) = serde_json::from_str::<ClientMsg>(text) else {
        return;
    };
    match msg {
        ClientMsg::Hello { .. } => {}
        ClientMsg::Name { name } => {
            let name = clean_name(&name);
            if !studio.peers.contains_key(id) {
                return;
            }
            if let Some(peer) = studio.peers.get_mut(id) {
                peer.name = name.clone();
            }
            if let Some(rec) = studio.recording.as_mut() {
                if let Some(track) = rec.tracks.get_mut(id) {
                    track.name = name.clone();
                }
            }
            broadcast(
                studio,
                "",
                &ServerMsg::Name {
                    id: id.to_owned(),
                    name,
                },
            );
        }
        ClientMsg::Rec { on } => {
            if studio.host_id.as_deref() != Some(id) {
                if let Some(peer) = studio.peers.get(id) {
                    let _ = send_json(
                        &peer.tx,
                        &ServerMsg::Err {
                            m: "only the host records".into(),
                        },
                    );
                }
                return;
            }
            if on {
                if studio.recording.is_none() {
                    start_recording(studio, data_dir);
                }
            } else if studio.recording.is_some() {
                stop_recording(studio);
            }
        }
    }
}

fn handle_audio(studio: &mut Studio, id: &str, bin: &[u8]) {
    let pcm = &bin[..bin.len() & !1];
    if pcm.is_empty() || pcm.len() > SAMPLE_RATE as usize * 4 {
        return;
    }
    let Some((name, role)) = studio
        .peers
        .get(id)
        .map(|p| (p.name.clone(), p.role.clone()))
    else {
        return;
    };
    let frame = encode_frame(id, &name, pcm);
    for (pid, other) in &studio.peers {
        if pid == id {
            continue;
        }
        let _ = other.tx.send(Message::Binary(frame.clone().into()));
    }
    let Some(timeline) = studio
        .recording
        .as_ref()
        .map(|r| timeline_samples(r.started))
    else {
        return;
    };
    let Some(rec) = studio.recording.as_mut() else {
        return;
    };
    if !rec.tracks.contains_key(id) {
        open_track(rec, id, &name, &role, false);
    }
    let Some(track) = rec.tracks.get_mut(id) else {
        return;
    };
    let gap = wav::silence_gap(track.wav.samples, timeline, (pcm.len() / 2) as u64);
    if gap > 0 {
        let _ = track.wav.write_silence(gap);
    }
    let _ = track.wav.write_pcm(pcm);
}

fn start_recording(studio: &mut Studio, data_dir: &Path) {
    let id = unix_ms().to_string();
    let dir = data_dir.join(&id);
    let _ = std::fs::create_dir_all(&dir);
    let mut rec = Recording {
        id: id.clone(),
        started: Instant::now(),
        started_unix_ms: unix_ms(),
        tracks: HashMap::new(),
        dir,
    };
    let peers: Vec<(String, String, String)> = studio
        .peers
        .iter()
        .map(|(pid, p)| (pid.clone(), p.name.clone(), p.role.clone()))
        .collect();
    for (pid, name, role) in peers {
        open_track(&mut rec, &pid, &name, &role, false);
    }
    studio.recording = Some(rec);
    broadcast(studio, "", &ServerMsg::Rec { on: true, sid: id });
}

fn stop_recording(studio: &mut Studio) {
    let Some(rec) = studio.recording.take() else { return };
    let sid = rec.id.clone();
    finalize(rec);
    broadcast(studio, "", &ServerMsg::Rec { on: false, sid });
}

fn open_track(rec: &mut Recording, id: &str, name: &str, role: &str, pad_now: bool) {
    let path = rec.dir.join(format!("{id}.wav"));
    let mut wav = match WavWriter::create(&path) {
        Ok(w) => w,
        Err(err) => {
            eprintln!("track create failed: {err}");
            return;
        }
    };
    if pad_now {
        let n = timeline_samples(rec.started);
        let _ = wav.write_silence(n);
    }
    rec.tracks.insert(
        id.to_owned(),
        LiveTrack {
            name: name.to_owned(),
            role: role.to_owned(),
            wav,
        },
    );
}

fn finalize(mut rec: Recording) {
    let timeline = timeline_samples(rec.started);
    for track in rec.tracks.values_mut() {
        let _ = track.wav.pad_to(timeline);
    }
    let mut pcm_tracks = Vec::new();
    let mut infos = Vec::new();
    for (id, track) in &rec.tracks {
        let file = format!("{id}.wav");
        let path = rec.dir.join(&file);
        if let Ok(pcm) = wav::read_pcm(&path) {
            pcm_tracks.push(pcm);
        }
        infos.push(TrackInfo {
            id: id.clone(),
            name: track.name.clone(),
            role: track.role.clone(),
            file,
        });
    }
    if wav::write_mix(&rec.dir.join("mix.wav"), &pcm_tracks).is_ok() {
        infos.insert(
            0,
            TrackInfo {
                id: "mix".into(),
                name: "Mix".into(),
                role: "mix".into(),
                file: "mix.wav".into(),
            },
        );
    }
    let duration_ms = timeline.saturating_mul(1000) / SAMPLE_RATE as u64;
    let meta = SessionInfo {
        id: rec.id.clone(),
        started_unix_ms: rec.started_unix_ms,
        duration_ms,
        sample_rate: SAMPLE_RATE,
        live: false,
        tracks: infos,
    };
    if let Ok(text) = serde_json::to_string_pretty(&meta) {
        let _ = std::fs::write(rec.dir.join("meta.json"), text);
    }
}

fn leave(studio: &mut Studio, id: &str) {
    studio.peers.remove(id);
    let was_host = studio.host_id.as_deref() == Some(id);
    broadcast(studio, "", &ServerMsg::Leave { id: id.to_owned() });
    if was_host {
        studio.host_id = studio.peers.keys().next().cloned();
        if let Some(hid) = studio.host_id.clone() {
            if let Some(peer) = studio.peers.get_mut(&hid) {
                peer.role = "host".to_owned();
            }
            broadcast(
                studio,
                "",
                &ServerMsg::Role {
                    id: hid,
                    role: "host".into(),
                },
            );
        }
        if studio.recording.is_some() {
            stop_recording(studio);
        }
    }
}

fn broadcast(studio: &Studio, skip: &str, msg: &ServerMsg) {
    let Ok(text) = serde_json::to_string(msg) else { return };
    let message = Message::Text(text.into());
    for (id, peer) in &studio.peers {
        if id == skip {
            continue;
        }
        let _ = peer.tx.send(message.clone());
    }
}

fn send_json(tx: &mpsc::UnboundedSender<Message>, msg: &ServerMsg) -> bool {
    let Ok(text) = serde_json::to_string(msg) else { return false };
    tx.send(Message::Text(text.into())).is_ok()
}

fn peer_infos(studio: &Studio) -> Vec<PeerInfo> {
    studio
        .peers
        .iter()
        .map(|(id, p)| PeerInfo {
            id: id.clone(),
            name: p.name.clone(),
            role: p.role.clone(),
        })
        .collect()
}

fn rec_flag(studio: &Studio) -> (bool, String) {
    match &studio.recording {
        Some(rec) => (true, rec.id.clone()),
        None => (false, String::new()),
    }
}

fn encode_frame(id: &str, name: &str, pcm: &[u8]) -> Vec<u8> {
    let id_b = id.as_bytes();
    let name_b = name.as_bytes();
    let id_len = id_b.len().min(255);
    let name_len = name_b.len().min(255);
    let mut out = Vec::with_capacity(4 + id_len + name_len + pcm.len());
    out.extend_from_slice(b"B1");
    out.push(id_len as u8);
    out.extend_from_slice(&id_b[..id_len]);
    out.push(name_len as u8);
    out.extend_from_slice(&name_b[..name_len]);
    out.extend_from_slice(pcm);
    out
}

fn timeline_samples(started: Instant) -> u64 {
    (started.elapsed().as_secs_f64() * SAMPLE_RATE as f64) as u64
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn safe_id(id: &str) -> bool {
    !id.is_empty() && id.len() < 24 && id.chars().all(|c| c.is_ascii_digit())
}

fn safe_wav(file: &str) -> bool {
    let Some(stem) = file.strip_suffix(".wav") else {
        return false;
    };
    !stem.is_empty()
        && stem.len() < 40
        && stem
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn read_sessions(root: &Path) -> Vec<SessionInfo> {
    let Ok(rd) = std::fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for ent in rd.flatten() {
        let meta = ent.path().join("meta.json");
        let Ok(text) = std::fs::read_to_string(meta) else {
            continue;
        };
        if let Ok(info) = serde_json::from_str::<SessionInfo>(&text) {
            out.push(info);
        }
    }
    out.sort_by(|a, b| b.started_unix_ms.cmp(&a.started_unix_ms));
    out
}

fn recover_sessions(root: &Path) {
    let Ok(rd) = std::fs::read_dir(root) else {
        return;
    };
    for ent in rd.flatten() {
        let meta_path = ent.path().join("meta.json");
        let Ok(text) = std::fs::read_to_string(&meta_path) else {
            continue;
        };
        let Ok(mut info) = serde_json::from_str::<SessionInfo>(&text) else {
            continue;
        };
        if !info.live {
            continue;
        }
        info.live = false;
        if let Ok(text) = serde_json::to_string_pretty(&info) {
            let _ = std::fs::write(meta_path, text);
        }
    }
}
