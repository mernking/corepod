//! 48 kHz mono 16-bit WAV, written so every track shares one timeline.

use std::fs::File;
use std::io::{self, Seek, SeekFrom, Write};
use std::path::Path;

use crate::proto::SAMPLE_RATE;

pub fn header(data_len: u32, sample_rate: u32) -> [u8; 44] {
    let mut h = [0u8; 44];
    h[0..4].copy_from_slice(b"RIFF");
    h[4..8].copy_from_slice(&(36 + data_len).to_le_bytes());
    h[8..12].copy_from_slice(b"WAVE");
    h[12..16].copy_from_slice(b"fmt ");
    h[16..20].copy_from_slice(&16u32.to_le_bytes());
    h[20..22].copy_from_slice(&1u16.to_le_bytes());
    h[22..24].copy_from_slice(&1u16.to_le_bytes());
    h[24..28].copy_from_slice(&sample_rate.to_le_bytes());
    h[28..32].copy_from_slice(&(sample_rate * 2).to_le_bytes());
    h[32..34].copy_from_slice(&2u16.to_le_bytes());
    h[34..36].copy_from_slice(&16u16.to_le_bytes());
    h[36..40].copy_from_slice(b"data");
    h[40..44].copy_from_slice(&data_len.to_le_bytes());
    h
}

/// Silence samples to insert before `incoming` so the track meets the session clock.
pub fn silence_gap(track_samples: u64, timeline_samples: u64, incoming: u64) -> u64 {
    let start_at = timeline_samples.saturating_sub(incoming);
    start_at.saturating_sub(track_samples).min(SAMPLE_RATE as u64 * 3)
}

pub struct WavWriter {
    file: File,
    pub samples: u64,
}

impl WavWriter {
    pub fn create(path: &Path) -> io::Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut file = File::create(path)?;
        file.write_all(&header(0, SAMPLE_RATE))?;
        Ok(Self { file, samples: 0 })
    }

    pub fn write_silence(&mut self, n: u64) -> io::Result<()> {
        if n == 0 {
            return Ok(());
        }
        let chunk = [0u8; 4096];
        let mut left = n * 2;
        while left > 0 {
            let take = chunk.len().min(left as usize);
            self.file.write_all(&chunk[..take])?;
            left -= take as u64;
        }
        self.samples += n;
        self.punch_header()?;
        Ok(())
    }

    pub fn write_pcm(&mut self, pcm: &[u8]) -> io::Result<()> {
        let pcm = &pcm[..pcm.len() & !1];
        if pcm.is_empty() {
            return Ok(());
        }
        self.file.write_all(pcm)?;
        self.samples += (pcm.len() / 2) as u64;
        self.punch_header()?;
        Ok(())
    }

    pub fn pad_to(&mut self, n: u64) -> io::Result<()> {
        if n > self.samples {
            self.write_silence(n - self.samples)?;
        }
        Ok(())
    }

    fn punch_header(&mut self) -> io::Result<()> {
        let data_len = u32::try_from(self.samples * 2).unwrap_or(u32::MAX);
        let pos = self.file.stream_position()?;
        self.file.seek(SeekFrom::Start(0))?;
        self.file.write_all(&header(data_len, SAMPLE_RATE))?;
        self.file.seek(SeekFrom::Start(pos))?;
        Ok(())
    }
}

pub fn read_pcm(path: &Path) -> io::Result<Vec<i16>> {
    let bytes = std::fs::read(path)?;
    if bytes.len() < 44 {
        return Ok(Vec::new());
    }
    let data = &bytes[44..bytes.len() & !1];
    Ok(data
        .chunks_exact(2)
        .map(|c| i16::from_le_bytes([c[0], c[1]]))
        .collect())
}

pub fn write_mix(path: &Path, tracks: &[Vec<i16>]) -> io::Result<()> {
    let n = tracks.iter().map(|t| t.len()).max().unwrap_or(0);
    let mut mixed = vec![0i16; n];
    let scale = if tracks.len() <= 1 { 1.0 } else { 0.6 };
    for track in tracks {
        for (i, sample) in track.iter().enumerate() {
            let acc = mixed[i] as i32 + (*sample as f32 * scale) as i32;
            mixed[i] = acc.clamp(i16::MIN as i32, i16::MAX as i32) as i16;
        }
    }
    let mut w = WavWriter::create(path)?;
    let mut bytes = Vec::with_capacity(mixed.len() * 2);
    for s in mixed {
        bytes.extend_from_slice(&s.to_le_bytes());
    }
    w.write_pcm(&bytes)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_is_canonical_wav() {
        let h = header(2, 48_000);
        assert_eq!(&h[0..4], b"RIFF");
        assert_eq!(&h[8..12], b"WAVE");
        assert_eq!(u32::from_le_bytes(h[4..8].try_into().unwrap()), 38);
        assert_eq!(u32::from_le_bytes(h[24..28].try_into().unwrap()), 48_000);
    }

    #[test]
    fn gap_lines_up_late_packets() {
        assert_eq!(silence_gap(0, 960, 960), 0);
        assert_eq!(silence_gap(0, 2_000, 960), 1_040);
        assert_eq!(silence_gap(100, 2_000, 960), 940);
        assert_eq!(silence_gap(2_000, 2_000, 960), 0);
    }
}
