//! Browser socket, microphone bridge, and take playback.
//! The studio UI stays in egui; this module is the wire.

use std::cell::{Cell, RefCell};

use js_sys::Function;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{BinaryType, CloseEvent, ErrorEvent, MessageEvent, WebSocket};

use crate::proto::{ClientMsg, PeerInfo, ServerMsg};

pub enum Event {
    Open,
    Closed,
    Welcome {
        id: String,
        role: String,
        peers: Vec<PeerInfo>,
        recording: bool,
        sid: String,
    },
    Join(PeerInfo),
    Leave { id: String },
    Name { id: String, name: String },
    Role { id: String, role: String },
    Rec { on: bool, sid: String },
    Level { id: String, name: String, peak: f32 },
    Err(String),
}

enum MicPhase {
    Idle,
    Pending,
    Live,
    Denied,
}

struct Sock {
    key: String,
    ws: WebSocket,
    monitor: bool,
    hello: String,
    opened: Cell<bool>,
    dead: Cell<bool>,
    _on_open: Closure<dyn FnMut(JsValue)>,
    _on_msg: Closure<dyn FnMut(MessageEvent)>,
    _on_close: Closure<dyn FnMut(CloseEvent)>,
    _on_err: Closure<dyn FnMut(ErrorEvent)>,
}

thread_local! {
    static SOCKETS: RefCell<Vec<Sock>> = RefCell::new(Vec::new());
    static EVENTS: RefCell<Vec<(String, Event)>> = RefCell::new(Vec::new());
    static MIC: RefCell<Vec<i16>> = RefCell::new(Vec::new());
    static MIC_PHASE: Cell<u8> = const { Cell::new(0) };
    static MIC_CB: RefCell<Option<Closure<dyn FnMut(js_sys::Float32Array)>>> = RefCell::new(None);
    static SILENT: RefCell<Option<String>> = RefCell::new(None);
    static HEALTH: Cell<i8> = const { Cell::new(-1) };
    static HEALTH_BUSY: Cell<bool> = const { Cell::new(false) };
    static TAKES: RefCell<Vec<crate::proto::SessionInfo>> = RefCell::new(Vec::new());
    static TAKES_BUSY: Cell<bool> = const { Cell::new(false) };
}

fn phase_now() -> MicPhase {
    match MIC_PHASE.get() {
        1 => MicPhase::Pending,
        2 => MicPhase::Live,
        3 => MicPhase::Denied,
        _ => MicPhase::Idle,
    }
}

pub fn mic_live() -> bool {
    matches!(phase_now(), MicPhase::Live)
}

pub fn mic_denied() -> bool {
    matches!(phase_now(), MicPhase::Denied)
}

pub fn mic_pending() -> bool {
    matches!(phase_now(), MicPhase::Pending)
}

pub fn set_silent_peer(id: Option<String>) {
    SILENT.with(|s| *s.borrow_mut() = id);
}

pub fn drain_events() -> Vec<(String, Event)> {
    EVENTS.with(|q| std::mem::take(&mut *q.borrow_mut()))
}

pub fn drain_mic() -> Vec<i16> {
    MIC.with(|q| std::mem::take(&mut *q.borrow_mut()))
}

pub fn engine_up() -> Option<bool> {
    match HEALTH.get() {
        1 => Some(true),
        0 => Some(false),
        _ => None,
    }
}

pub fn takes() -> Vec<crate::proto::SessionInfo> {
    TAKES.with(|t| t.borrow().clone())
}

pub fn guest_link() -> String {
    let Some(window) = web_sys::window() else {
        return String::new();
    };
    let loc = window.location();
    let origin = loc.origin().unwrap_or_default();
    let path = loc.pathname().unwrap_or_else(|_| "/".into());
    format!("{origin}{path}?as=guest")
}

pub fn forced_guest() -> bool {
    web_sys::window()
        .and_then(|w| w.location().search().ok())
        .map(|q| q.contains("as=guest"))
        .unwrap_or(false)
}

pub fn load_name() -> String {
    web_sys::window()
        .and_then(|w| w.local_storage().ok().flatten())
        .and_then(|s| s.get_item("booth-name").ok().flatten())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Ada".into())
}

pub fn save_name(name: &str) {
    if let Some(storage) = web_sys::window().and_then(|w| w.local_storage().ok().flatten()) {
        let _ = storage.set_item("booth-name", name);
    }
}

fn push_event(key: &str, event: Event) {
    EVENTS.with(|q| q.borrow_mut().push((key.to_owned(), event)));
}

fn ws_url() -> String {
    let Some(window) = web_sys::window() else {
        return "ws://127.0.0.1:8080/ws".into();
    };
    let loc = window.location();
    let proto = loc.protocol().unwrap_or_else(|_| "http:".into());
    let ws = if proto == "https:" { "wss:" } else { "ws:" };
    let host = loc.host().unwrap_or_else(|_| "127.0.0.1:8080".into());
    format!("{ws}//{host}/ws")
}

pub fn connect(key: &str, name: &str, role: &str, monitor: bool) {
    disconnect(key);
    let hello = serde_json::to_string(&ClientMsg::Hello {
        name: name.to_owned(),
        role: role.to_owned(),
    })
    .unwrap_or_else(|_| "{\"t\":\"hello\",\"name\":\"Guest\",\"role\":\"guest\"}".into());
    let ws = match WebSocket::new(&ws_url()) {
        Ok(ws) => ws,
        Err(err) => {
            push_event(key, Event::Err(format!("socket failed: {err:?}")));
            return;
        }
    };
    ws.set_binary_type(BinaryType::Arraybuffer);

    let key_open = key.to_owned();
    let on_open = Closure::wrap(Box::new(move |_ev: JsValue| {
        let key = key_open.clone();
        let sent = SOCKETS.with(|socks| {
            let socks = socks.borrow();
            let Some(sock) = socks.iter().find(|s| s.key == key) else {
                return false;
            };
            let ok = sock.ws.send_with_str(&sock.hello).is_ok();
            if ok {
                sock.opened.set(true);
            }
            ok
        });
        if sent {
            push_event(&key, Event::Open);
        } else {
            push_event(&key, Event::Err("could not introduce this seat".into()));
        }
    }) as Box<dyn FnMut(JsValue)>);

    let key_msg = key.to_owned();
    let on_msg = Closure::wrap(Box::new(move |ev: MessageEvent| {
        let data = ev.data();
        if let Some(text) = data.as_string() {
            if let Some(event) = parse_server(&text) {
                push_event(&key_msg, event);
            }
            return;
        }
        let buf = js_sys::Uint8Array::new(&data);
        let mut bytes = vec![0u8; buf.length() as usize];
        buf.copy_to(&mut bytes[..]);
        let Some((id, name, pcm)) = parse_frame(&bytes) else {
            return;
        };
        let silent = SILENT.with(|s| s.borrow().as_deref() == Some(id.as_str()));
        if monitor && !silent {
            play_pcm_js(&id, &pcm);
        }
        push_event(
            &key_msg,
            Event::Level {
                id,
                name,
                peak: peak_of(&pcm),
            },
        );
    }) as Box<dyn FnMut(MessageEvent)>);

    let key_close = key.to_owned();
    let on_close = Closure::wrap(Box::new(move |_ev: CloseEvent| {
        SOCKETS.with(|socks| {
            if let Some(sock) = socks.borrow().iter().find(|s| s.key == key_close) {
                sock.dead.set(true);
                sock.opened.set(false);
            }
        });
        push_event(&key_close, Event::Closed);
    }) as Box<dyn FnMut(CloseEvent)>);

    let key_err = key.to_owned();
    let on_err = Closure::wrap(Box::new(move |_ev: ErrorEvent| {
        push_event(&key_err, Event::Err("the studio link dropped".into()));
    }) as Box<dyn FnMut(ErrorEvent)>);

    ws.set_onopen(Some(on_open.as_ref().unchecked_ref()));
    ws.set_onmessage(Some(on_msg.as_ref().unchecked_ref()));
    ws.set_onclose(Some(on_close.as_ref().unchecked_ref()));
    ws.set_onerror(Some(on_err.as_ref().unchecked_ref()));

    SOCKETS.with(|socks| {
        socks.borrow_mut().push(Sock {
            key: key.to_owned(),
            ws,
            monitor,
            hello,
            opened: Cell::new(false),
            dead: Cell::new(false),
            _on_open: on_open,
            _on_msg: on_msg,
            _on_close: on_close,
            _on_err: on_err,
        });
    });
}

pub fn disconnect(key: &str) {
    let removed = SOCKETS.with(|socks| {
        let mut socks = socks.borrow_mut();
        if let Some(i) = socks.iter().position(|s| s.key == key) {
            Some(socks.remove(i))
        } else {
            None
        }
    });
    if let Some(sock) = removed {
        let _ = sock.ws.close();
    }
}

pub fn sweep() {
    SOCKETS.with(|socks| socks.borrow_mut().retain(|s| !s.dead.get()));
}

pub fn send_pcm(key: &str, pcm: &[i16]) {
    if pcm.is_empty() {
        return;
    }
    let mut bytes = Vec::with_capacity(pcm.len() * 2);
    for sample in pcm {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    SOCKETS.with(|socks| {
        let socks = socks.borrow();
        if let Some(sock) = socks.iter().find(|s| s.key == key && s.opened.get()) {
            let _ = sock.ws.send_with_u8_array(&bytes);
        }
    });
}

pub fn send_json(key: &str, msg: &ClientMsg) {
    let Ok(text) = serde_json::to_string(msg) else {
        return;
    };
    SOCKETS.with(|socks| {
        let socks = socks.borrow();
        if let Some(sock) = socks.iter().find(|s| s.key == key && s.opened.get()) {
            let _ = sock.ws.send_with_str(&text);
        }
    });
}

pub fn request_mic() {
    if !matches!(phase_now(), MicPhase::Idle | MicPhase::Denied) {
        return;
    }
    MIC_PHASE.set(1);
    let cb_js = MIC_CB.with(|slot| {
        if slot.borrow().is_none() {
            let closure = Closure::wrap(Box::new(move |samples: js_sys::Float32Array| {
                let n = samples.length() as usize;
                MIC.with(|q| {
                    let mut q = q.borrow_mut();
                    if q.len() > 48_000 {
                        let drop_n = q.len() - 24_000;
                        q.drain(0..drop_n);
                    }
                    for i in 0..n {
                        let s = samples.get_index(i as u32).clamp(-1.0, 1.0);
                        q.push((s * 32_767.0) as i16);
                    }
                });
            }) as Box<dyn FnMut(js_sys::Float32Array)>);
            *slot.borrow_mut() = Some(closure);
        }
        slot.borrow().as_ref().map(|c| JsValue::from(c.as_ref().clone()))
    });
    let Some(cb_js) = cb_js else {
        MIC_PHASE.set(3);
        return;
    };
    wasm_bindgen_futures::spawn_local(async move {
        let ok = match call_audio("startMic", &[cb_js]) {
            Ok(promise) => {
                match wasm_bindgen_futures::JsFuture::from(js_sys::Promise::from(promise)).await {
                    Ok(value) => value.as_bool().unwrap_or(false),
                    Err(_) => false,
                }
            }
            Err(_) => false,
        };
        MIC_PHASE.set(if ok { 2 } else { 3 });
    });
}

pub fn poll_health() {
    if HEALTH_BUSY.get() {
        return;
    }
    HEALTH_BUSY.set(true);
    wasm_bindgen_futures::spawn_local(async move {
        let ok = fetch_ok("/api/health").await;
        HEALTH.set(if ok { 1 } else { 0 });
        HEALTH_BUSY.set(false);
    });
}

pub fn poll_takes() {
    if TAKES_BUSY.get() {
        return;
    }
    TAKES_BUSY.set(true);
    wasm_bindgen_futures::spawn_local(async move {
        if let Some(list) = fetch_takes().await {
            TAKES.with(|t| *t.borrow_mut() = list);
        }
        TAKES_BUSY.set(false);
    });
}

pub fn play_take(url: &str) {
    let url = url.to_owned();
    wasm_bindgen_futures::spawn_local(async move {
        let Some(window) = web_sys::window() else { return };
        let Ok(resp) = wasm_bindgen_futures::JsFuture::from(window.fetch_with_str(&url)).await else {
            return;
        };
        let Ok(resp) = resp.dyn_into::<web_sys::Response>() else { return };
        if !resp.ok() {
            return;
        }
        let Ok(buf_promise) = resp.array_buffer() else { return };
        let Ok(buf) = wasm_bindgen_futures::JsFuture::from(buf_promise).await else { return };
        let _ = call_audio("playWav", &[buf]);
    });
}

fn play_pcm_js(id: &str, pcm: &[i16]) {
    let arr = js_sys::Float32Array::new_with_length(pcm.len() as u32);
    for (i, sample) in pcm.iter().enumerate() {
        arr.set_index(i as u32, *sample as f32 / 32_768.0);
    }
    let _ = call_audio("playPcm", &[JsValue::from_str(id), arr.into()]);
}

fn call_audio(method: &str, args: &[JsValue]) -> Result<JsValue, JsValue> {
    let window = web_sys::window().ok_or(JsValue::NULL)?;
    let audio = js_sys::Reflect::get(&window, &JsValue::from_str("BoothAudio"))?;
    let func = js_sys::Reflect::get(&audio, &JsValue::from_str(method))?;
    let func: Function = func.dyn_into()?;
    let arr = js_sys::Array::new();
    for arg in args {
        arr.push(arg);
    }
    func.apply(&audio, &arr)
}

async fn fetch_ok(url: &str) -> bool {
    let Some(window) = web_sys::window() else { return false };
    let Ok(resp) = wasm_bindgen_futures::JsFuture::from(window.fetch_with_str(url)).await else {
        return false;
    };
    resp.dyn_into::<web_sys::Response>().map(|r| r.ok()).unwrap_or(false)
}

async fn fetch_takes() -> Option<Vec<crate::proto::SessionInfo>> {
    let window = web_sys::window()?;
    let resp = wasm_bindgen_futures::JsFuture::from(window.fetch_with_str("/api/sessions")).await.ok()?;
    let resp = resp.dyn_into::<web_sys::Response>().ok()?;
    if !resp.ok() {
        return None;
    }
    let text = wasm_bindgen_futures::JsFuture::from(resp.text().ok()?).await.ok()?;
    let text = text.as_string()?;
    serde_json::from_str(&text).ok()
}

fn parse_server(text: &str) -> Option<Event> {
    match serde_json::from_str::<ServerMsg>(text).ok()? {
        ServerMsg::Welcome { id, role, peers, recording, sid } => Some(Event::Welcome {
            id,
            role,
            peers,
            recording,
            sid,
        }),
        ServerMsg::Join { id, name, role } => Some(Event::Join(PeerInfo { id, name, role })),
        ServerMsg::Leave { id } => Some(Event::Leave { id }),
        ServerMsg::Name { id, name } => Some(Event::Name { id, name }),
        ServerMsg::Role { id, role } => Some(Event::Role { id, role }),
        ServerMsg::Rec { on, sid } => Some(Event::Rec { on, sid }),
        ServerMsg::Err { m } => Some(Event::Err(m)),
    }
}

fn parse_frame(data: &[u8]) -> Option<(String, String, Vec<i16>)> {
    if data.len() < 4 || data[0] != b'B' || data[1] != b'1' {
        return None;
    }
    let mut i = 2usize;
    let id_len = *data.get(i)? as usize;
    i += 1;
    let id = std::str::from_utf8(data.get(i..i + id_len)?).ok()?.to_owned();
    i += id_len;
    let name_len = *data.get(i)? as usize;
    i += 1;
    let name = std::str::from_utf8(data.get(i..i + name_len)?).ok()?.to_owned();
    i += name_len;
    let pcm_bytes = data.get(i..)?;
    if pcm_bytes.len() % 2 != 0 {
        return None;
    }
    let pcm = pcm_bytes
        .chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]))
        .collect();
    Some((id, name, pcm))
}

fn peak_of(pcm: &[i16]) -> f32 {
    let mut peak = 0f32;
    for sample in pcm {
        peak = peak.max((*sample as f32).abs() / 32_768.0);
    }
    peak
}
