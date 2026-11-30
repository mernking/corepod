//! Booth — the studio surface. egui, in the browser, talking to the local engine.

use std::collections::VecDeque;

use crate::link::{self, Event};
use crate::proto::{ClientMsg, PeerInfo, SessionInfo};

const BG: egui::Color32 = egui::Color32::from_rgb(0x12, 0x14, 0x10);
const SURFACE: egui::Color32 = egui::Color32::from_rgb(0x1c, 0x1f, 0x18);
const RAISED: egui::Color32 = egui::Color32::from_rgb(0x2a, 0x2e, 0x24);
const HOVER: egui::Color32 = egui::Color32::from_rgb(0x34, 0x39, 0x2c);
const LINE: egui::Color32 = egui::Color32::from_rgb(0x3a, 0x3e, 0x32);
const FG: egui::Color32 = egui::Color32::from_rgb(0xec, 0xea, 0xe2);
const MUTED: egui::Color32 = egui::Color32::from_rgb(0x9a, 0x9b, 0x90);
const SIGNAL: egui::Color32 = egui::Color32::from_rgb(0xd6, 0xf2, 0x5c);
const INK: egui::Color32 = egui::Color32::from_rgb(0x1a, 0x1c, 0x12);
const REC: egui::Color32 = egui::Color32::from_rgb(0xe2, 0x3d, 0x2b);

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Green,
    Live,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RolePick {
    Host,
    Guest,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Conn {
    Idle,
    Connecting,
    Live,
    Down,
}

struct PeerView {
    id: String,
    name: String,
    role: String,
    level: f32,
    peaks: VecDeque<f32>,
}

struct Seat {
    key: &'static str,
    conn: Conn,
    self_id: String,
    role: String,
    peers: Vec<PeerView>,
    peaks: VecDeque<f32>,
    level: f32,
    recording: bool,
    rec_at: Option<f64>,
    want: bool,
    retry_at: f64,
}

impl Seat {
    fn new(key: &'static str) -> Self {
        Self {
            key,
            conn: Conn::Idle,
            self_id: String::new(),
            role: "guest".into(),
            peers: Vec::new(),
            peaks: VecDeque::new(),
            level: 0.0,
            recording: false,
            rec_at: None,
            want: false,
            retry_at: 0.0,
        }
    }

    fn apply(&mut self, event: Event, now: f64) {
        match event {
            Event::Open => {}
            Event::Closed => {
                self.conn = Conn::Down;
                self.retry_at = now + 1.2;
            }
            Event::Welcome {
                id,
                role,
                peers,
                recording,
                sid: _,
            } => {
                self.conn = Conn::Live;
                self.self_id = id;
                self.role = role;
                self.peers = peers.into_iter().map(PeerView::from).collect();
                self.set_recording(recording, now);
            }
            Event::Join(peer) => {
                if peer.id == self.self_id {
                    return;
                }
                if let Some(existing) = self.peers.iter_mut().find(|p| p.id == peer.id) {
                    existing.name = peer.name;
                    existing.role = peer.role;
                } else {
                    self.peers.push(PeerView::from(peer));
                }
            }
            Event::Leave { id } => self.peers.retain(|p| p.id != id),
            Event::Name { id, name } => {
                if let Some(peer) = self.peers.iter_mut().find(|p| p.id == id) {
                    peer.name = name;
                }
            }
            Event::Role { id, role } => {
                if id == self.self_id {
                    self.role = role;
                } else if let Some(peer) = self.peers.iter_mut().find(|p| p.id == id) {
                    peer.role = role;
                }
            }
            Event::Rec { on, sid: _ } => self.set_recording(on, now),
            Event::Level { id, name, peak } => {
                if id == self.self_id {
                    return;
                }
                if let Some(peer) = self.peers.iter_mut().find(|p| p.id == id) {
                    if !name.is_empty() {
                        peer.name = name;
                    }
                    push_peak(&mut peer.peaks, peak);
                    peer.level = peer.level.max(peak);
                } else {
                    let mut peer = PeerView {
                        id,
                        name,
                        role: "guest".into(),
                        level: peak,
                        peaks: VecDeque::new(),
                    };
                    push_peak(&mut peer.peaks, peak);
                    self.peers.push(peer);
                }
            }
            Event::Err(_) => {}
        }
    }

    fn set_recording(&mut self, on: bool, now: f64) {
        if on && !self.recording {
            self.rec_at = Some(now);
        }
        if !on {
            self.rec_at = None;
        }
        self.recording = on;
    }

    fn decay(&mut self) {
        decay(&mut self.level);
        for peer in &mut self.peers {
            decay(&mut peer.level);
        }
    }
}

impl From<PeerInfo> for PeerView {
    fn from(peer: PeerInfo) -> Self {
        Self {
            id: peer.id,
            name: peer.name,
            role: peer.role,
            level: 0.0,
            peaks: VecDeque::new(),
        }
    }
}

struct StudioApp {
    phase: Phase,
    name: String,
    role: RolePick,
    guest_name: String,
    guest_name_sent: String,
    mic_on: bool,
    ptt: bool,
    monitor_guest: bool,
    link: String,
    you: Seat,
    guest: Seat,
    status: String,
    hid_loading: bool,
    last_health: f64,
    last_takes: f64,
    takes: Vec<SessionInfo>,
}

impl StudioApp {
    fn new(cc: &eframe::CreationContext<'_>) -> Self {
        install_style(&cc.egui_ctx);
        let forced = link::forced_guest();
        Self {
            phase: Phase::Green,
            name: link::load_name(),
            role: if forced { RolePick::Guest } else { RolePick::Host },
            guest_name: "Alex".into(),
            guest_name_sent: "Alex".into(),
            mic_on: true,
            ptt: false,
            monitor_guest: false,
            link: link::guest_link(),
            you: Seat::new("you"),
            guest: Seat::new("guest"),
            status: String::new(),
            hid_loading: false,
            last_health: -10.0,
            last_takes: -10.0,
            takes: Vec::new(),
        }
    }

    fn pump(&mut self, now: f64) {
        if !self.hid_loading {
            self.hid_loading = true;
            let _ = js_sys::eval("document.getElementById('booth-loading')?.remove()");
        }
        link::sweep();
        let events = link::drain_events();
        for (key, event) in events {
            if let Event::Err(ref message) = event {
                self.status = message.clone();
            }
            if let Event::Rec { on: false, .. } = event {
                self.last_takes = 0.0;
            }
            if key == "you" {
                self.you.apply(event, now);
            } else if key == "guest" {
                self.guest.apply(event, now);
            }
        }

        if self.guest.want && !self.guest.self_id.is_empty() && !self.monitor_guest {
            link::set_silent_peer(Some(self.guest.self_id.clone()));
        } else {
            link::set_silent_peer(None);
        }

        self.route_mic();
        self.you.decay();
        self.guest.decay();
        self.retry(now);

        if self.guest.conn == Conn::Live && self.guest_name != self.guest_name_sent {
            link::send_json(
                "guest",
                &ClientMsg::Name {
                    name: self.guest_name.clone(),
                },
            );
            self.guest_name_sent = self.guest_name.clone();
        }

        let health_every = if link::engine_up() == Some(false) { 1.0 } else { 3.0 };
        if now - self.last_health > health_every {
            self.last_health = now;
            link::poll_health();
        }
        if now - self.last_takes > 2.5 {
            self.last_takes = now;
            link::poll_takes();
        }
        self.takes = link::takes();
    }

    fn route_mic(&mut self) {
        let pcm = link::drain_mic();
        if pcm.is_empty() {
            return;
        }
        let peak = peak_of(&pcm);
        let dest = if self.phase == Phase::Live && self.ptt && self.role == RolePick::Host {
            Some("guest")
        } else if self.phase == Phase::Live && self.mic_on {
            Some("you")
        } else {
            None
        };
        if self.phase == Phase::Green || dest == Some("you") {
            push_peak(&mut self.you.peaks, peak);
            self.you.level = self.you.level.max(peak);
        }
        if dest == Some("guest") {
            push_peak(&mut self.guest.peaks, peak);
            self.guest.level = self.guest.level.max(peak);
        }
        if let Some(key) = dest {
            link::send_pcm(key, &pcm);
        }
    }

    fn retry(&mut self, now: f64) {
        for (key, name, role, monitor) in self.wanted() {
            let seat = if key == "you" { &mut self.you } else { &mut self.guest };
            if seat.want && seat.conn == Conn::Down && now >= seat.retry_at {
                seat.conn = Conn::Connecting;
                seat.retry_at = now + 2.0;
                link::connect(key, &name, role, monitor);
            }
        }
    }

    fn wanted(&self) -> Vec<(&'static str, String, &'static str, bool)> {
        let mut out = Vec::new();
        if self.you.want {
            // After a welcome demotion, keep the server role on reconnect.
            let role = if self.you.conn == Conn::Down && !self.you.role.is_empty() {
                if self.you.role == "host" { "host" } else { "guest" }
            } else if self.role == RolePick::Host {
                "host"
            } else {
                "guest"
            };
            out.push(("you", self.name.clone(), role, true));
        }
        if self.guest.want {
            out.push(("guest", self.guest_name.clone(), "guest", false));
        }
        out
    }

    fn enter(&mut self) {
        let name = {
            let trimmed = self.name.trim();
            if trimmed.is_empty() {
                "Ada".to_owned()
            } else {
                trimmed.to_owned()
            }
        };
        self.name = name;
        link::save_name(&self.name);
        link::request_mic();
        let role = if self.role == RolePick::Host { "host" } else { "guest" };
        self.you.want = true;
        self.you.conn = Conn::Connecting;
        self.you.role = role.into();
        link::connect("you", &self.name, role, true);
        if self.role == RolePick::Host {
            self.guest.want = true;
            self.guest.conn = Conn::Connecting;
            self.guest.role = "guest".into();
            self.guest_name_sent = self.guest_name.clone();
            link::connect("guest", &self.guest_name, "guest", false);
        }
        self.phase = Phase::Live;
        self.status.clear();
    }

    fn leave_studio(&mut self) {
        self.you.want = false;
        self.guest.want = false;
        link::disconnect("you");
        link::disconnect("guest");
        self.you = Seat::new("you");
        self.guest = Seat::new("guest");
        self.phase = Phase::Green;
        self.ptt = false;
    }

    fn blip(&mut self, key: &str, freq: f32) {
        let pcm = tone(freq, 460);
        let peak = peak_of(&pcm);
        link::send_pcm(key, &pcm);
        let seat = if key == "guest" { &mut self.guest } else { &mut self.you };
        push_peak(&mut seat.peaks, peak);
        seat.level = 0.8;
    }
}

impl eframe::App for StudioApp {
    fn clear_color(&self, _visuals: &egui::Visuals) -> [f32; 4] {
        let c = BG;
        [c.r() as f32 / 255.0, c.g() as f32 / 255.0, c.b() as f32 / 255.0, 1.0]
    }

    fn persist_egui_memory(&self) -> bool {
        false
    }

    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        let now = ctx.input(|i| i.time);
        self.pump(now);
        ctx.request_repaint_after(std::time::Duration::from_millis(33));

        let typing = ctx.wants_keyboard_input();
        let space = ctx.input(|i| i.key_down(egui::Key::Space));
        if self.phase == Phase::Live && self.role == RolePick::Host && !typing {
            self.ptt = space;
        } else if !typing {
            self.ptt = false;
        }

        egui::CentralPanel::default()
            .frame(egui::Frame::NONE.fill(BG).inner_margin(egui::Margin::same(16)))
            .show(ctx, |ui| match self.phase {
                Phase::Green => self.green(ui),
                Phase::Live => self.live(ui, now),
            });
    }
}

impl StudioApp {
    fn green(&mut self, ui: &mut egui::Ui) {
        let narrow = ui.available_width() < 640.0;
        ui.add_space(if narrow { 8.0 } else { 28.0 });
        ui.horizontal(|ui| {
            if !narrow {
                ui.add_space(28.0);
            }
            ui.vertical(|ui| {
                ui.set_max_width(480.0);
                eyebrow(ui, "Local studio");
                ui.add_space(4.0);
                ui.label(
                    egui::RichText::new("Booth")
                        .size(if narrow { 44.0 } else { 56.0 })
                        .family(egui::FontFamily::Name("Fraunces".into()))
                        .color(FG),
                );
                ui.add_space(6.0);
                ui.label(
                    egui::RichText::new("A room on this machine. Every voice is its own stream and, when you roll, its own track.")
                        .size(16.0)
                        .color(MUTED),
                );
                ui.add_space(18.0);
                engine_line(ui);
                ui.add_space(16.0);

                card(ui, |ui| {
                    ui.label(egui::RichText::new("Your name").size(13.0).color(MUTED));
                    ui.add_space(4.0);
                    ui.add(
                        egui::TextEdit::singleline(&mut self.name)
                            .desired_width(f32::INFINITY)
                            .char_limit(32),
                    );
                    ui.add_space(12.0);
                    ui.label(egui::RichText::new("Role").size(13.0).color(MUTED));
                    ui.add_space(4.0);
                    ui.horizontal(|ui| {
                        if choice(ui, "Host", self.role == RolePick::Host) {
                            self.role = RolePick::Host;
                        }
                        if choice(ui, "Guest", self.role == RolePick::Guest) {
                            self.role = RolePick::Guest;
                        }
                    });
                    ui.add_space(14.0);
                    ui.horizontal(|ui| {
                        ui.label(egui::RichText::new("Microphone").size(13.0).color(MUTED));
                        ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            ui.label(
                                egui::RichText::new(mic_label()).size(13.0).color(if link::mic_live() { SIGNAL } else { MUTED }),
                            );
                        });
                    });
                    ui.add_space(6.0);
                    waveform(ui, &self.you.peaks, if link::mic_live() { SIGNAL } else { MUTED });
                    ui.add_space(8.0);
                    if ghost(ui, "Check microphone") {
                        link::request_mic();
                    }
                    ui.add_space(8.0);
                    ui.label(
                        egui::RichText::new("Headphones. You'll hear the other seats, not yourself.")
                            .size(13.0)
                            .color(MUTED),
                    );
                });

                ui.add_space(14.0);
                if wide_button(ui, "Enter studio", SIGNAL, INK) {
                    self.enter();
                }
                ui.add_space(12.0);
                ui.label(
                    egui::RichText::new("Live monitor now. Separate masters land as WAV takes. Waiting room, video, and the edit bay are next.")
                        .size(13.0)
                        .color(MUTED),
                );
                if !self.status.is_empty() {
                    ui.add_space(8.0);
                    ui.label(egui::RichText::new(&self.status).size(13.0).color(REC));
                }
            });
        });
    }

    fn live(&mut self, ui: &mut egui::Ui, now: f64) {
        let narrow = ui.available_width() < 860.0;
        let recording = self.you.recording;
        let host = self.you.role == "host";
        let mut record_clicked = false;
        let mut leave_clicked = false;

        ui.horizontal(|ui| {
            ui.vertical(|ui| {
                eyebrow(ui, "Booth");
                ui.label(
                    egui::RichText::new(if recording { "Recording" } else { "Standby" })
                        .size(22.0)
                        .family(egui::FontFamily::Name("Fraunces".into()))
                        .color(FG),
                );
            });
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if host {
                    record_clicked = record_button(ui, recording);
                } else {
                    ui.label(egui::RichText::new("Waiting for host").size(13.0).color(MUTED));
                }
                ui.add_space(12.0);
                ui.label(
                    egui::RichText::new(clock(recording, self.you.rec_at, now))
                        .font(egui::FontId::monospace(20.0))
                        .color(if recording { FG } else { MUTED }),
                );
            });
        });
        ui.add_space(4.0);
        ui.horizontal(|ui| {
            engine_line(ui);
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if ghost_small(ui, "Leave") {
                    leave_clicked = true;
                }
            });
        });
        rule(ui);
        ui.add_space(8.0);

        let guest_id = self.guest.self_id.clone();
        let show_bench = self.role == RolePick::Host;

        let tiles = |ui: &mut egui::Ui, app: &mut StudioApp| {
            let tile_w = if narrow {
                ui.available_width()
            } else {
                ((ui.available_width() - 12.0) / 2.0).max(220.0)
            };
            ui.horizontal_wrapped(|ui| {
                person_tile(
                    ui,
                    tile_w,
                    &app.name,
                    if host { "Host" } else { "Guest" },
                    true,
                    app.you.level,
                    &app.you.peaks,
                    conn_label(app.you.conn),
                    SIGNAL,
                );
                for peer in app.you.peers.iter().filter(|p| p.id != guest_id) {
                    person_tile(
                        ui,
                        tile_w,
                        &peer.name,
                        if peer.role == "host" { "Host" } else { "Guest" },
                        false,
                        peer.level,
                        &peer.peaks,
                        "Live",
                        FG,
                    );
                }
            });
            ui.add_space(8.0);
            ui.horizontal(|ui| {
                if toggle(ui, app.mic_on, if app.mic_on { "Mic open" } else { "Mic muted" }) {
                    app.mic_on = !app.mic_on;
                    if app.mic_on {
                        link::request_mic();
                    }
                }
                ui.add_space(8.0);
                if ghost_small(ui, "Tone") {
                    app.blip("you", 392.0);
                }
                if !link::mic_live() {
                    ui.add_space(8.0);
                    ui.label(egui::RichText::new(mic_label()).size(13.0).color(MUTED));
                }
            });
        };

        if narrow || !show_bench {
            tiles(ui, self);
            ui.add_space(12.0);
            if show_bench {
                self.bench(ui, true);
            } else {
                self.guest_link_block(ui);
            }
            ui.add_space(16.0);
            self.takes(ui);
        } else {
            ui.horizontal_top(|ui| {
                let main_w = (ui.available_width() - 320.0).max(280.0);
                ui.allocate_ui_with_layout(
                    egui::vec2(main_w, ui.available_height()),
                    egui::Layout::top_down(egui::Align::Min),
                    |ui| {
                        tiles(ui, self);
                        ui.add_space(16.0);
                        self.takes(ui);
                    },
                );
                ui.add_space(16.0);
                ui.allocate_ui_with_layout(
                    egui::vec2(300.0, ui.available_height()),
                    egui::Layout::top_down(egui::Align::Min),
                    |ui| {
                        self.bench(ui, false);
                    },
                );
            });
        }

        if record_clicked && host && self.you.conn == Conn::Live {
            link::send_json("you", &ClientMsg::Rec { on: !recording });
        }
        if leave_clicked {
            self.leave_studio();
        }
        if !self.status.is_empty() {
            ui.add_space(6.0);
            ui.label(egui::RichText::new(&self.status).size(13.0).color(REC));
        }
    }

    fn bench(&mut self, ui: &mut egui::Ui, full: bool) {
        card(ui, |ui| {
            if !full {
                ui.set_min_width(260.0);
            }
            eyebrow(ui, "Second device");
            ui.add_space(4.0);
            ui.label(
                egui::RichText::new("A real second feed")
                    .size(18.0)
                    .family(egui::FontFamily::Name("Fraunces".into()))
                    .color(FG),
            );
            ui.add_space(4.0);
            ui.label(
                egui::RichText::new("Same room, own track. Hold to talk from this seat, or hand the link to someone else.")
                    .size(13.0)
                    .color(MUTED),
            );
            ui.add_space(10.0);
            ui.add(egui::TextEdit::singleline(&mut self.guest_name).desired_width(f32::INFINITY).char_limit(32));
            ui.add_space(8.0);
            waveform(ui, &self.guest.peaks, SIGNAL);
            ui.add_space(8.0);
            let held = hold_button(ui, if self.ptt { "Talking" } else { "Hold to talk" }, self.ptt);
            self.ptt = held;
            ui.add_space(8.0);
            ui.horizontal(|ui| {
                if ghost_small(ui, "Guest tone") {
                    self.blip("guest", 523.0);
                }
                ui.add_space(8.0);
                let label = if self.monitor_guest { "Hearing guest" } else { "Guest muted here" };
                if toggle(ui, self.monitor_guest, label) {
                    self.monitor_guest = !self.monitor_guest;
                }
            });
            ui.add_space(6.0);
            ui.label(
                egui::RichText::new(conn_label(self.guest.conn))
                    .size(12.0)
                    .color(MUTED),
            );
            ui.add_space(8.0);
            self.guest_link_block(ui);
        });
    }

    fn guest_link_block(&self, ui: &mut egui::Ui) {
        ui.label(egui::RichText::new("Guest link").size(12.0).color(MUTED));
        ui.label(
            egui::RichText::new(&self.link)
                .font(egui::FontId::monospace(12.0))
                .color(FG),
        );
    }

    fn takes(&mut self, ui: &mut egui::Ui) {
        ui.label(
            egui::RichText::new("Takes")
                .size(18.0)
                .family(egui::FontFamily::Name("Fraunces".into()))
                .color(FG),
        );
        ui.add_space(4.0);
        if self.takes.is_empty() {
            ui.label(
                egui::RichText::new("Nothing on the reel yet. Record, and each person gets a WAV.")
                    .size(13.0)
                    .color(MUTED),
            );
            return;
        }
        let takes = self.takes.clone();
        egui::ScrollArea::vertical().max_height(220.0).show(ui, |ui| {
            for take in takes {
                ui.add_space(6.0);
                ui.horizontal(|ui| {
                    ui.label(
                        egui::RichText::new(format!("Take · {}", fmt_ms(take.duration_ms)))
                            .size(14.0)
                            .color(FG),
                    );
                });
                ui.horizontal_wrapped(|ui| {
                    for track in &take.tracks {
                        let label = if track.role == "mix" {
                            "Play mix".to_owned()
                        } else {
                            format!("Play {}", track.name)
                        };
                        if ghost_small(ui, &label) {
                            link::play_take(&format!("/api/sessions/{}/{}", take.id, track.file));
                        }
                    }
                });
            }
        });
    }
}

fn install_style(ctx: &egui::Context) {
    let mut fonts = egui::FontDefinitions::default();
    fonts.font_data.insert(
        "Outfit".to_owned(),
        std::sync::Arc::new(egui::FontData::from_static(include_bytes!(
            "../../public/fonts/Outfit-Regular.ttf"
        ))),
    );
    fonts.font_data.insert(
        "Fraunces".to_owned(),
        std::sync::Arc::new(egui::FontData::from_static(include_bytes!(
            "../../public/fonts/Fraunces-Regular.ttf"
        ))),
    );
    fonts
        .families
        .entry(egui::FontFamily::Proportional)
        .or_default()
        .insert(0, "Outfit".to_owned());
    fonts.families.insert(
        egui::FontFamily::Name("Fraunces".into()),
        vec!["Fraunces".to_owned()],
    );
    ctx.set_fonts(fonts);

    let mut visuals = egui::Visuals::dark();
    visuals.panel_fill = BG;
    visuals.window_fill = SURFACE;
    visuals.extreme_bg_color = BG;
    visuals.faint_bg_color = RAISED;
    visuals.widgets.noninteractive.bg_fill = SURFACE;
    visuals.widgets.noninteractive.fg_stroke = egui::Stroke::new(1.0, FG);
    visuals.widgets.noninteractive.bg_stroke = egui::Stroke::new(1.0, LINE);
    visuals.widgets.inactive.bg_fill = RAISED;
    visuals.widgets.inactive.fg_stroke = egui::Stroke::new(1.0, FG);
    visuals.widgets.inactive.bg_stroke = egui::Stroke::new(1.0, LINE);
    visuals.widgets.hovered.bg_fill = HOVER;
    visuals.widgets.hovered.fg_stroke = egui::Stroke::new(1.0, FG);
    visuals.widgets.hovered.bg_stroke = egui::Stroke::new(1.0, LINE);
    visuals.widgets.active.bg_fill = SIGNAL;
    visuals.widgets.active.fg_stroke = egui::Stroke::new(1.0, INK);
    visuals.widgets.active.bg_stroke = egui::Stroke::new(1.0, SIGNAL);
    visuals.widgets.open.bg_fill = RAISED;
    visuals.widgets.open.fg_stroke = egui::Stroke::new(1.0, FG);
    visuals.selection.bg_fill = egui::Color32::from_rgb(0x3c, 0x47, 0x18);
    visuals.selection.stroke = egui::Stroke::new(1.0, SIGNAL);
    visuals.hyperlink_color = SIGNAL;
    visuals.window_stroke = egui::Stroke::new(1.0, LINE);
    ctx.set_visuals(visuals);
    ctx.style_mut(|style| {
        style.spacing.item_spacing = egui::vec2(8.0, 8.0);
        style.spacing.button_padding = egui::vec2(12.0, 8.0);
        style.text_styles.insert(
            egui::TextStyle::Heading,
            egui::FontId::new(22.0, egui::FontFamily::Name("Fraunces".into())),
        );
        style.text_styles.insert(egui::TextStyle::Body, egui::FontId::proportional(16.0));
        style.text_styles.insert(egui::TextStyle::Button, egui::FontId::proportional(15.0));
        style.text_styles.insert(egui::TextStyle::Small, egui::FontId::proportional(13.0));
        style.text_styles.insert(egui::TextStyle::Monospace, egui::FontId::monospace(14.0));
    });
}

fn card(ui: &mut egui::Ui, body: impl FnOnce(&mut egui::Ui)) {
    egui::Frame::NONE
        .fill(SURFACE)
        .stroke(egui::Stroke::new(1.0, LINE))
        .corner_radius(egui::CornerRadius::same(16))
        .inner_margin(egui::Margin::same(16))
        .show(ui, body);
}

fn eyebrow(ui: &mut egui::Ui, text: &str) {
    ui.label(
        egui::RichText::new(text.to_uppercase())
            .size(11.0)
            .color(SIGNAL)
            .extra_letter_spacing(1.2),
    );
}

fn engine_line(ui: &mut egui::Ui) {
    let (label, color) = match link::engine_up() {
        Some(true) => ("Engine live", SIGNAL),
        Some(false) => ("Engine offline", REC),
        None => ("Finding engine", MUTED),
    };
    ui.horizontal(|ui| {
        let (rect, _) = ui.allocate_exact_size(egui::vec2(8.0, 8.0), egui::Sense::hover());
        ui.painter().circle_filled(rect.center(), 4.0, color);
        ui.label(egui::RichText::new(label).size(13.0).color(color));
    });
}

fn waveform(ui: &mut egui::Ui, peaks: &VecDeque<f32>, color: egui::Color32) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(ui.available_width(), 56.0), egui::Sense::hover());
    ui.painter().rect_filled(rect, egui::CornerRadius::same(8), BG);
    let n = 42usize;
    let gap = 3.0;
    let bar_w = ((rect.width() - 16.0) - gap * (n as f32 - 1.0)) / n as f32;
    let left = rect.left() + 8.0;
    for i in 0..n {
        let value = bar_at(peaks, n, i);
        let bh = ((rect.height() - 16.0) * value).max(2.0);
        let x = left + i as f32 * (bar_w + gap);
        let y = rect.center().y - bh / 2.0;
        ui.painter().rect_filled(
            egui::Rect::from_min_size(egui::pos2(x, y), egui::vec2(bar_w.max(1.0), bh)),
            egui::CornerRadius::same(2),
            color,
        );
    }
}

fn bar_at(peaks: &VecDeque<f32>, n: usize, i: usize) -> f32 {
    if peaks.is_empty() {
        return 0.0;
    }
    if peaks.len() >= n {
        peaks[peaks.len() - n + i]
    } else if i < n - peaks.len() {
        0.0
    } else {
        peaks[i - (n - peaks.len())]
    }
}

fn person_tile(
    ui: &mut egui::Ui,
    width: f32,
    name: &str,
    role: &str,
    yours: bool,
    level: f32,
    peaks: &VecDeque<f32>,
    state: &str,
    wave: egui::Color32,
) {
    ui.allocate_ui_with_layout(
        egui::vec2(width, 0.0),
        egui::Layout::top_down(egui::Align::Min),
        |ui| {
            card(ui, |ui| {
                ui.set_min_width((width - 8.0).max(0.0));
                ui.horizontal(|ui| {
                    ui.label(egui::RichText::new(name).size(18.0).color(FG));
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let (fg, bg) = if yours { (INK, SIGNAL) } else { (FG, RAISED) };
                        let _ = ui.add(
                            egui::Button::new(egui::RichText::new(role).size(11.0).color(fg)).fill(bg),
                        );
                    });
                });
                ui.label(egui::RichText::new(state).size(12.0).color(MUTED));
                ui.add_space(6.0);
                waveform(ui, peaks, wave);
                ui.add_space(6.0);
                meter(ui, level);
            });
        },
    );
}

fn meter(ui: &mut egui::Ui, level: f32) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(ui.available_width(), 4.0), egui::Sense::hover());
    ui.painter().rect_filled(rect, egui::CornerRadius::same(2), BG);
    let w = rect.width() * level.clamp(0.0, 1.0);
    if w > 0.0 {
        let mut bar = rect;
        bar.set_width(w);
        ui.painter().rect_filled(bar, egui::CornerRadius::same(2), SIGNAL);
    }
}

fn record_button(ui: &mut egui::Ui, recording: bool) -> bool {
    let (rect, resp) = ui.allocate_exact_size(egui::vec2(148.0, 48.0), egui::Sense::click());
    let hot = resp.hovered() || resp.is_pointer_button_down_on();
    let fill = if recording {
        RAISED
    } else if hot {
        egui::Color32::from_rgb(0xf0, 0x55, 0x42)
    } else {
        REC
    };
    ui.painter().rect_filled(rect, egui::CornerRadius::same(24), fill);
    if recording {
        let dot = egui::Rect::from_center_size(rect.center() - egui::vec2(28.0, 0.0), egui::vec2(10.0, 10.0));
        ui.painter().rect_filled(dot, egui::CornerRadius::same(2), REC);
        ui.painter().text(
            rect.center() + egui::vec2(8.0, 0.0),
            egui::Align2::CENTER_CENTER,
            "Stop",
            egui::FontId::proportional(16.0),
            FG,
        );
    } else {
        ui.painter().circle_filled(rect.center() - egui::vec2(32.0, 0.0), 5.0, FG);
        ui.painter().text(
            rect.center() + egui::vec2(8.0, 0.0),
            egui::Align2::CENTER_CENTER,
            "Record",
            egui::FontId::proportional(16.0),
            FG,
        );
    }
    resp.clicked()
}

fn hold_button(ui: &mut egui::Ui, label: &str, held: bool) -> bool {
    let (rect, resp) = ui.allocate_exact_size(egui::vec2(ui.available_width(), 48.0), egui::Sense::click_and_drag());
    let down = resp.is_pointer_button_down_on() || held;
    ui.painter().rect_filled(rect, egui::CornerRadius::same(14), if down { SIGNAL } else { RAISED });
    ui.painter().text(
        rect.center(),
        egui::Align2::CENTER_CENTER,
        label,
        egui::FontId::proportional(16.0),
        if down { INK } else { FG },
    );
    down
}

fn wide_button(ui: &mut egui::Ui, label: &str, fill: egui::Color32, fg: egui::Color32) -> bool {
    let (rect, resp) = ui.allocate_exact_size(egui::vec2(ui.available_width().min(480.0), 52.0), egui::Sense::click());
    let fill = if resp.hovered() { HOVER.max_color(fill) } else { fill };
    let _ = fill;
    let fill = if resp.hovered() && fill == SIGNAL {
        egui::Color32::from_rgb(0xe4, 0xf7, 0x86)
    } else {
        fill
    };
    ui.painter().rect_filled(rect, egui::CornerRadius::same(14), fill);
    ui.painter().text(rect.center(), egui::Align2::CENTER_CENTER, label, egui::FontId::proportional(16.0), fg);
    resp.clicked()
}

fn ghost(ui: &mut egui::Ui, label: &str) -> bool {
    ui.add_sized(
        [ui.available_width(), 40.0],
        egui::Button::new(egui::RichText::new(label).size(14.0).color(FG)).fill(RAISED),
    )
    .clicked()
}

fn ghost_small(ui: &mut egui::Ui, label: &str) -> bool {
    ui.add(egui::Button::new(egui::RichText::new(label).size(13.0).color(FG)).fill(RAISED))
        .clicked()
}

fn choice(ui: &mut egui::Ui, label: &str, on: bool) -> bool {
    let (fg, bg) = if on { (INK, SIGNAL) } else { (FG, RAISED) };
    ui.add(egui::Button::new(egui::RichText::new(label).size(14.0).color(fg)).fill(bg))
        .clicked()
}

fn toggle(ui: &mut egui::Ui, on: bool, label: &str) -> bool {
    let (fg, bg) = if on { (INK, SIGNAL) } else { (FG, RAISED) };
    ui.add(egui::Button::new(egui::RichText::new(label).size(13.0).color(fg)).fill(bg))
        .clicked()
}

fn rule(ui: &mut egui::Ui) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(ui.available_width(), 8.0), egui::Sense::hover());
    ui.painter().hline(rect.x_range(), rect.center().y, egui::Stroke::new(1.0, LINE));
}

fn conn_label(conn: Conn) -> &'static str {
    match conn {
        Conn::Idle => "Idle",
        Conn::Connecting => "Connecting",
        Conn::Live => "In the room",
        Conn::Down => "Reconnecting",
    }
}

fn mic_label() -> &'static str {
    if link::mic_live() {
        "Mic live"
    } else if link::mic_pending() {
        "Asking for the mic"
    } else if link::mic_denied() {
        "No mic — use a tone"
    } else {
        "Mic idle"
    }
}

fn clock(recording: bool, rec_at: Option<f64>, now: f64) -> String {
    if !recording {
        return "00:00".into();
    }
    let elapsed = rec_at.map(|t| (now - t).max(0.0)).unwrap_or(0.0) as u64;
    format!("{:02}:{:02}", elapsed / 60, elapsed % 60)
}

fn fmt_ms(ms: u64) -> String {
    let s = ms / 1000;
    format!("{:02}:{:02}", s / 60, s % 60)
}

fn push_peak(peaks: &mut VecDeque<f32>, peak: f32) {
    peaks.push_back(peak.clamp(0.0, 1.0));
    while peaks.len() > 64 {
        peaks.pop_front();
    }
}

fn decay(level: &mut f32) {
    *level *= 0.84;
    if *level < 0.015 {
        *level = 0.0;
    }
}

fn peak_of(pcm: &[i16]) -> f32 {
    pcm.iter().fold(0f32, |acc, s| acc.max((*s as f32).abs() / 32_768.0))
}

fn tone(freq: f32, ms: u32) -> Vec<i16> {
    let sr = 48_000.0f32;
    let n = ((sr * ms as f32) / 1000.0) as usize;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let t = i as f32 / n as f32;
        let env = (t * 30.0).min(1.0) * ((1.0 - t) * 12.0).min(1.0);
        let a = (i as f32 * freq * std::f32::consts::TAU / sr).sin();
        let b = (i as f32 * freq * 2.0 * std::f32::consts::TAU / sr).sin() * 0.25;
        out.push(((a + b) * env * 0.45 * 32_767.0) as i16);
    }
    out
}

trait MaxColor {
    fn max_color(self, other: egui::Color32) -> egui::Color32;
}
impl MaxColor for egui::Color32 {
    fn max_color(self, _other: egui::Color32) -> egui::Color32 {
        self
    }
}

pub fn boot() {
    use wasm_bindgen::JsCast;
    let canvas = web_sys::window()
        .and_then(|w| w.document())
        .and_then(|d| d.get_element_by_id("booth_canvas"))
        .and_then(|el| el.dyn_into::<web_sys::HtmlCanvasElement>().ok());
    let Some(canvas) = canvas else {
        let _ = js_sys::eval(
            "const n=document.getElementById('booth-status'); if(n) n.textContent='Studio canvas missing.';",
        );
        return;
    };
    wasm_bindgen_futures::spawn_local(async move {
        let started = eframe::WebRunner::new()
            .start(
                canvas,
                eframe::WebOptions::default(),
                Box::new(|cc| Ok(Box::new(StudioApp::new(cc)))),
            )
            .await;
        if let Err(err) = started {
            let message = serde_json::to_string(&format!("{err:?}")).unwrap_or_else(|_| "\"failed\"".into());
            let _ = js_sys::eval(&format!(
                "const n=document.getElementById('booth-status'); if(n) n.textContent='The studio surface failed to start.'; console.error({message});"
            ));
        }
    });
}
