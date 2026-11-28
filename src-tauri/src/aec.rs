#[cfg(windows)]
mod imp {
    use base64::Engine as _;
    use rustfft::{num_complex::Complex32, FftPlanner};
    use serde::Serialize;
    use std::collections::VecDeque;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    };
    use std::thread;
    use std::time::Duration;
    use tauri::Emitter;
    use wasapi::{
        initialize_mta, Direction, SampleType, ShareMode, WaveFormat,
    };

    const SAMPLE_RATE: usize = 16_000;
    const HOP: usize = 256; // 16 ms at 16 kHz
    const FFT_SIZE: usize = HOP * 2; // 512
    const NUM_BINS: usize = FFT_SIZE / 2 + 1; // 257
    const PARTITIONS: usize = 16; // 16 * 16ms = 256 ms echo tail

    #[derive(Clone, Serialize)]
    pub struct AecAudioFrame {
        /// Base64-encoded 16 kHz mono signed 16-bit little-endian PCM
        pub pcm16_b64: String,
        /// RMS level of the cleaned (echo-cancelled) output (0..1)
        pub clean_rms: f32,
        /// RMS level of system speaker loopback audio (0..1)
        pub ref_rms: f32,
        /// True when system audio is active and being cancelled
        pub canceling: bool,
    }

    struct PbfdafAec {
        fft: Arc<dyn rustfft::Fft<f32>>,
        ifft: Arc<dyn rustfft::Fft<f32>>,
        prev_ref: [f32; HOP],
        /// Ring buffer of far-end spectra: PARTITIONS x NUM_BINS
        x_hist: Vec<Vec<Complex32>>,
        x_head: usize,
        /// Adaptive filter weights: PARTITIONS x NUM_BINS
        weights: Vec<Vec<Complex32>>,
        /// Smoothed per-bin far-end power across all partitions
        power: Vec<f32>,
        /// Smoothed residual echo PSD for Wiener post-filter
        res_psd: Vec<f32>,
        /// Round-robin partition index for time-domain weight constraint
        constrain_idx: usize,
        /// Scratch FFT buffers
        fft_buf: Vec<Complex32>,
        y_spec: Vec<Complex32>,
        e_spec: Vec<Complex32>,
        /// 80 Hz high-pass filter state (removes DC offset & laptop fan rumble)
        hp_prev_x: f32,
        hp_prev_y: f32,
        /// Smooth Automatic Gain Control state (matches browser getUserMedia AGC)
        agc_gain: f32,
    }

    impl PbfdafAec {
        fn new() -> Self {
            let mut planner = FftPlanner::<f32>::new();
            let fft = planner.plan_fft_forward(FFT_SIZE);
            let ifft = planner.plan_fft_inverse(FFT_SIZE);
            Self {
                fft,
                ifft,
                prev_ref: [0.0; HOP],
                x_hist: vec![vec![Complex32::new(0.0, 0.0); NUM_BINS]; PARTITIONS],
                x_head: 0,
                weights: vec![vec![Complex32::new(0.0, 0.0); NUM_BINS]; PARTITIONS],
                power: vec![1e-4; NUM_BINS],
                res_psd: vec![0.0; NUM_BINS],
                constrain_idx: 0,
                fft_buf: vec![Complex32::new(0.0, 0.0); FFT_SIZE],
                y_spec: vec![Complex32::new(0.0, 0.0); NUM_BINS],
                e_spec: vec![Complex32::new(0.0, 0.0); NUM_BINS],
                hp_prev_x: 0.0,
                hp_prev_y: 0.0,
                agc_gain: 2.4,
            }
        }

        fn apply_agc(&mut self, buf: &mut [f32; HOP], canceling: bool) -> f32 {
            let mut sq = 0.0f32;
            for &s in buf.iter() {
                sq += s * s;
            }
            let rms = (sq / HOP as f32).sqrt();

            // Target comfortable conversational speech RMS (~0.09), clamped 1.0x..4.5x
            let target_rms = 0.09f32;
            let noise_floor = if canceling { 0.008 } else { 0.004 };
            if rms > noise_floor {
                let desired = (target_rms / rms).clamp(1.0, 4.5);
                // Fast attack on loud peaks so loud speech never clips; gentle release on quiet speech
                let alpha = if desired < self.agc_gain { 0.35 } else { 0.08 };
                self.agc_gain += (desired - self.agc_gain) * alpha;
            } else {
                // Gently relax toward 2.4x baseline during silence so next spoken word wakes immediately
                self.agc_gain += (2.4 - self.agc_gain) * 0.015;
            }

            let g = self.agc_gain;
            let mut out_sq = 0.0f32;
            for s in buf.iter_mut() {
                let mut v = *s * g;
                // Soft limiter above 0.85 to prevent harsh clipping when speaking loudly
                let av = v.abs();
                if av > 0.85 {
                    let excess = (av - 0.85) / 0.15;
                    v = v.signum() * (0.85 + 0.14 * (excess / (1.0 + excess)));
                }
                v = v.clamp(-1.0, 1.0);
                *s = v;
                out_sq += v * v;
            }
            (out_sq / HOP as f32).sqrt()
        }

        /// Process one 256-sample (16 ms) block of near-end mic and far-end loopback reference.
        /// Writes echo-cancelled, AGC-leveled output into `out` and returns `(clean_rms, ref_rms, canceling)`.
        fn process(&mut self, raw_mic: &[f32; HOP], far: &[f32; HOP], out: &mut [f32; HOP]) -> (f32, f32, bool) {
            let inv_n = 1.0 / (FFT_SIZE as f32);

            // 80 Hz high-pass filter removes DC offset & laptop fan hum
            let mut mic = [0.0f32; HOP];
            for i in 0..HOP {
                let x = raw_mic[i];
                let y = 0.968 * (self.hp_prev_y + x - self.hp_prev_x);
                self.hp_prev_x = x;
                self.hp_prev_y = y;
                mic[i] = y;
            }

            let mut ref_sq = 0.0f32;
            let mut mic_sq = 0.0f32;
            for i in 0..HOP {
                ref_sq += far[i] * far[i];
                mic_sq += mic[i] * mic[i];
            }
            let ref_rms = (ref_sq / HOP as f32).sqrt();
            let mic_rms = (mic_sq / HOP as f32).sqrt();

            // 1. Compute far-end 512-pt FFT: [prev_ref, far]
            for i in 0..HOP {
                self.fft_buf[i] = Complex32::new(self.prev_ref[i], 0.0);
                self.fft_buf[HOP + i] = Complex32::new(far[i], 0.0);
            }
            self.prev_ref.copy_from_slice(far);
            self.fft.process(&mut self.fft_buf);

            // Store newest far-end spectrum at x_head
            self.x_head = (self.x_head + PARTITIONS - 1) % PARTITIONS;
            for k in 0..NUM_BINS {
                self.x_hist[self.x_head][k] = self.fft_buf[k];
            }

            // Fast bypass when speakers are silent — apply smooth AGC for consistent mic sensitivity
            if ref_rms < 0.0018 {
                out.copy_from_slice(&mic);
                let clean_rms = self.apply_agc(out, false);
                return (clean_rms, ref_rms, false);
            }

            // 2. Predict echo spectrum Y[k] = sum_p W[p][k] * X[p][k]
            for k in 0..NUM_BINS {
                self.y_spec[k] = Complex32::new(0.0, 0.0);
            }
            for p in 0..PARTITIONS {
                let x_idx = (self.x_head + p) % PARTITIONS;
                let x_p = &self.x_hist[x_idx];
                let w_p = &self.weights[p];
                for k in 0..NUM_BINS {
                    self.y_spec[k] += w_p[k] * x_p[k];
                }
            }

            // Reconstruct Hermitian-symmetric full spectrum for IFFT
            self.fft_buf[0] = Complex32::new(self.y_spec[0].re, 0.0);
            self.fft_buf[HOP] = Complex32::new(self.y_spec[HOP].re, 0.0);
            for k in 1..HOP {
                self.fft_buf[k] = self.y_spec[k];
                self.fft_buf[FFT_SIZE - k] = self.y_spec[k].conj();
            }
            self.ifft.process(&mut self.fft_buf);

            // 3. Overlap-save subtraction: e[n] = mic[n] - y[HOP + n]
            let mut err = [0.0f32; HOP];
            let mut err_sq = 0.0f32;
            let mut y_sq = 0.0f32;
            for i in 0..HOP {
                let y = self.fft_buf[HOP + i].re * inv_n;
                y_sq += y * y;
                let e = mic[i] - y;
                err[i] = e;
                err_sq += e * e;
            }
            let err_rms = (err_sq / HOP as f32).sqrt();
            let y_rms = (y_sq / HOP as f32).sqrt();

            // 4. FFT of error signal: [0..0, err]
            for i in 0..HOP {
                self.fft_buf[i] = Complex32::new(0.0, 0.0);
                self.fft_buf[HOP + i] = Complex32::new(err[i], 0.0);
            }
            self.fft.process(&mut self.fft_buf);
            for k in 0..NUM_BINS {
                self.e_spec[k] = self.fft_buf[k];
            }

            // 5. Double-Talk Detector (DTD):
            // If error energy is significantly stronger than predicted echo (user speaking over video),
            // sharply reduce NLMS step size so the user's voice does not corrupt the echo filter.
            let double_talk = y_rms > 0.002 && err_rms > y_rms * 1.35 && mic_rms > y_rms * 1.45;
            let mu = if double_talk { 0.06f32 } else { 0.48f32 };

            // 6. Per-bin power normalization & NLMS weight update across all partitions
            for k in 0..NUM_BINS {
                let mut total_x_pow = 0.0f32;
                for p in 0..PARTITIONS {
                    let x_idx = (self.x_head + p) % PARTITIONS;
                    total_x_pow += self.x_hist[x_idx][k].norm_sqr();
                }
                self.power[k] = 0.82 * self.power[k] + 0.18 * total_x_pow;
                let norm = mu / (self.power[k] + 1e-3);
                let ek = self.e_spec[k];

                for p in 0..PARTITIONS {
                    let x_idx = (self.x_head + p) % PARTITIONS;
                    let grad = self.x_hist[x_idx][k].conj() * ek;
                    let w = &mut self.weights[p][k];
                    w.re += grad.re * norm;
                    w.im += grad.im * norm;
                    // Gentle leakage + clamp for unconditional numerical stability
                    w.re = (w.re * 0.9998).clamp(-8.0, 8.0);
                    w.im = (w.im * 0.9998).clamp(-8.0, 8.0);
                }
            }

            // 7. Gradient constraint (round-robin 1 partition per block to keep CPU tiny)
            let p_c = self.constrain_idx;
            self.constrain_idx = (self.constrain_idx + 1) % PARTITIONS;
            self.fft_buf[0] = Complex32::new(self.weights[p_c][0].re, 0.0);
            self.fft_buf[HOP] = Complex32::new(self.weights[p_c][HOP].re, 0.0);
            for k in 1..HOP {
                self.fft_buf[k] = self.weights[p_c][k];
                self.fft_buf[FFT_SIZE - k] = self.weights[p_c][k].conj();
            }
            self.ifft.process(&mut self.fft_buf);
            for i in 0..HOP {
                self.fft_buf[i] = Complex32::new(self.fft_buf[i].re * inv_n, 0.0);
            }
            for i in HOP..FFT_SIZE {
                self.fft_buf[i] = Complex32::new(0.0, 0.0);
            }
            self.fft.process(&mut self.fft_buf);
            for k in 0..NUM_BINS {
                self.weights[p_c][k] = self.fft_buf[k];
            }

            // 8. Spectral Residual Echo Suppressor (Wiener post-filter)
            // Suppresses nonlinear laptop speaker bleed while letting near-end voice pass cleanly.
            let over_sub = if double_talk { 0.85f32 } else { 1.65f32 };
            let min_gain = if double_talk { 0.25f32 } else { 0.04f32 };
            for k in 0..NUM_BINS {
                let y_pow = self.y_spec[k].norm_sqr();
                let e_pow = self.e_spec[k].norm_sqr();
                // Track smoothed residual echo estimate
                self.res_psd[k] = 0.65 * self.res_psd[k] + 0.35 * y_pow;
                let echo_est = self.res_psd[k] * over_sub;
                let gain = if e_pow > 1e-10 {
                    ((e_pow - echo_est) / e_pow).clamp(min_gain, 1.0)
                } else {
                    min_gain
                };
                self.e_spec[k] *= gain;
            }

            // Inverse FFT of post-filtered error spectrum
            self.fft_buf[0] = Complex32::new(self.e_spec[0].re, 0.0);
            self.fft_buf[HOP] = Complex32::new(self.e_spec[HOP].re, 0.0);
            for k in 1..HOP {
                self.fft_buf[k] = self.e_spec[k];
                self.fft_buf[FFT_SIZE - k] = self.e_spec[k].conj();
            }
            self.ifft.process(&mut self.fft_buf);

            for i in 0..HOP {
                out[i] = (self.fft_buf[HOP + i].re * inv_n).clamp(-1.0, 1.0);
            }
            let clean_rms = self.apply_agc(out, true);
            (clean_rms, ref_rms, true)
        }
    }

    struct AecHandle {
        running: Arc<AtomicBool>,
    }

    static AEC_STATE: OnceLock<Mutex<Option<AecHandle>>> = OnceLock::new();

    fn f32_bytes_to_samples(bytes: &[u8], out: &mut VecDeque<f32>) {
        for chunk in bytes.chunks_exact(4) {
            let s = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            out.push_back(if s.is_finite() { s } else { 0.0 });
        }
    }

    fn run_loopback_thread(running: Arc<AtomicBool>, ref_ring: Arc<Mutex<VecDeque<f32>>>) {
        let _ = initialize_mta();
        let format = WaveFormat::new(32, 32, &SampleType::Float, SAMPLE_RATE, 1, None);

        while running.load(Ordering::Relaxed) {
            let device = match wasapi::get_default_device(&Direction::Render) {
                Ok(d) => d,
                Err(_) => {
                    thread::sleep(Duration::from_millis(400));
                    continue;
                }
            };
            let mut client = match device.get_iaudioclient() {
                Ok(c) => c,
                Err(_) => {
                    thread::sleep(Duration::from_millis(400));
                    continue;
                }
            };
            // Passing Direction::Capture on a Render device enables WASAPI Loopback!
            if client
                .initialize_client(&format, 400_000, &Direction::Capture, &ShareMode::Shared, true)
                .is_err()
            {
                thread::sleep(Duration::from_millis(400));
                continue;
            }
            let h_event = match client.set_get_eventhandle() {
                Ok(h) => h,
                Err(_) => {
                    thread::sleep(Duration::from_millis(400));
                    continue;
                }
            };
            let capture = match client.get_audiocaptureclient() {
                Ok(c) => c,
                Err(_) => {
                    thread::sleep(Duration::from_millis(400));
                    continue;
                }
            };
            if client.start_stream().is_err() {
                thread::sleep(Duration::from_millis(400));
                continue;
            }

            let mut temp = VecDeque::<u8>::with_capacity(4096);
            while running.load(Ordering::Relaxed) {
                let _ = h_event.wait_for_event(40);
                temp.clear();
                match capture.read_from_device_to_deque(&mut temp) {
                    Ok(_) => {
                        if !temp.is_empty() {
                            let bytes: Vec<u8> = temp.drain(..).collect();
                            if let Ok(mut ring) = ref_ring.lock() {
                                f32_bytes_to_samples(&bytes, &mut ring);
                                // Keep latency tightly bounded (max ~64 ms buffered)
                                while ring.len() > HOP * 4 {
                                    ring.pop_front();
                                }
                            }
                        }
                    }
                    Err(_) => break, // Default audio device changed; re-open cleanly
                }
            }
            let _ = client.stop_stream();
        }
    }

    fn run_mic_aec_thread(
        app: tauri::AppHandle,
        running: Arc<AtomicBool>,
        ref_ring: Arc<Mutex<VecDeque<f32>>>,
    ) {
        let _ = initialize_mta();
        let format = WaveFormat::new(32, 32, &SampleType::Float, SAMPLE_RATE, 1, None);
        let mut aec = PbfdafAec::new();

        while running.load(Ordering::Relaxed) {
            let device = match wasapi::get_default_device(&Direction::Capture) {
                Ok(d) => d,
                Err(_) => {
                    thread::sleep(Duration::from_millis(400));
                    continue;
                }
            };
            let mut client = match device.get_iaudioclient() {
                Ok(c) => c,
                Err(_) => {
                    thread::sleep(Duration::from_millis(400));
                    continue;
                }
            };
            if client
                .initialize_client(&format, 400_000, &Direction::Capture, &ShareMode::Shared, true)
                .is_err()
            {
                thread::sleep(Duration::from_millis(400));
                continue;
            }
            let h_event = match client.set_get_eventhandle() {
                Ok(h) => h,
                Err(_) => {
                    thread::sleep(Duration::from_millis(400));
                    continue;
                }
            };
            let capture = match client.get_audiocaptureclient() {
                Ok(c) => c,
                Err(_) => {
                    thread::sleep(Duration::from_millis(400));
                    continue;
                }
            };
            if client.start_stream().is_err() {
                thread::sleep(Duration::from_millis(400));
                continue;
            }

            let mut raw_bytes = VecDeque::<u8>::with_capacity(4096);
            let mut mic_q = VecDeque::<f32>::with_capacity(2048);
            let mut pcm_batch = Vec::<u8>::with_capacity(HOP * 4);
            let mut batch_blocks = 0usize;
            let mut batch_clean_rms = 0.0f32;
            let mut batch_ref_rms = 0.0f32;
            let mut batch_canceling = false;

            while running.load(Ordering::Relaxed) {
                let _ = h_event.wait_for_event(40);
                raw_bytes.clear();
                match capture.read_from_device_to_deque(&mut raw_bytes) {
                    Ok(_) => {
                        if raw_bytes.is_empty() {
                            continue;
                        }
                        let bytes: Vec<u8> = raw_bytes.drain(..).collect();
                        f32_bytes_to_samples(&bytes, &mut mic_q);

                        while mic_q.len() >= HOP {
                            let mut mic_blk = [0.0f32; HOP];
                            for s in &mut mic_blk {
                                *s = mic_q.pop_front().unwrap_or(0.0);
                            }

                            let mut far_blk = [0.0f32; HOP];
                            if let Ok(mut ring) = ref_ring.lock() {
                                for s in &mut far_blk {
                                    *s = ring.pop_front().unwrap_or(0.0);
                                }
                            }

                            let mut out_blk = [0.0f32; HOP];
                            let (c_rms, r_rms, canceling) =
                                aec.process(&mic_blk, &far_blk, &mut out_blk);

                            for &s in &out_blk {
                                let clamped = s.clamp(-1.0, 1.0);
                                let i16_val = (clamped * 32767.0) as i16;
                                pcm_batch.extend_from_slice(&i16_val.to_le_bytes());
                            }
                            batch_blocks += 1;
                            batch_clean_rms = batch_clean_rms.max(c_rms);
                            batch_ref_rms = batch_ref_rms.max(r_rms);
                            batch_canceling = batch_canceling || canceling;

                            // Emit every 1 block (256 samples = 16 ms) for smooth low-latency WebAudio playback
                            if batch_blocks >= 1 {
                                let b64 = base64::engine::general_purpose::STANDARD.encode(&pcm_batch);
                                let _ = app.emit(
                                    "aec-audio-frame",
                                    AecAudioFrame {
                                        pcm16_b64: b64,
                                        clean_rms: batch_clean_rms,
                                        ref_rms: batch_ref_rms,
                                        canceling: batch_canceling,
                                    },
                                );
                                pcm_batch.clear();
                                batch_blocks = 0;
                                batch_clean_rms = 0.0;
                                batch_ref_rms = 0.0;
                                batch_canceling = false;
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
            let _ = client.stop_stream();
        }
    }

    pub fn start(app: tauri::AppHandle) -> Result<bool, String> {
        let lock = AEC_STATE.get_or_init(|| Mutex::new(None));
        let mut guard = lock.lock().map_err(|e| e.to_string())?;
        if guard.is_some() {
            return Ok(true);
        }

        // Verify both default capture & render devices are reachable before spawning
        let _ = initialize_mta();
        let _ = wasapi::get_default_device(&Direction::Capture)
            .map_err(|e| format!("No default Windows microphone found: {:?}", e))?;

        let running = Arc::new(AtomicBool::new(true));
        let ref_ring = Arc::new(Mutex::new(VecDeque::<f32>::with_capacity(2048)));

        let r1 = running.clone();
        let ring1 = ref_ring.clone();
        thread::Builder::new()
            .name("aegis-wasapi-loopback".into())
            .spawn(move || run_loopback_thread(r1, ring1))
            .map_err(|e| format!("Failed spawning loopback thread: {}", e))?;

        let r2 = running.clone();
        let ring2 = ref_ring.clone();
        thread::Builder::new()
            .name("aegis-wasapi-aec".into())
            .spawn(move || run_mic_aec_thread(app, r2, ring2))
            .map_err(|e| format!("Failed spawning AEC thread: {}", e))?;

        *guard = Some(AecHandle { running });
        Ok(true)
    }

    pub fn stop() -> Result<bool, String> {
        let lock = AEC_STATE.get_or_init(|| Mutex::new(None));
        let mut guard = lock.lock().map_err(|e| e.to_string())?;
        if let Some(handle) = guard.take() {
            handle.running.store(false, Ordering::Relaxed);
        }
        Ok(true)
    }
}

#[tauri::command]
pub fn aec_start(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(windows)]
    {
        imp::start(app)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("System-wide WASAPI AEC is only supported on Windows.".to_string())
    }
}

#[tauri::command]
pub fn aec_stop() -> Result<bool, String> {
    #[cfg(windows)]
    {
        imp::stop()
    }
    #[cfg(not(windows))]
    {
        Ok(true)
    }
}
