const PENTATONIC_HZ = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25];

/**
 * Zero-dependency Web Audio synthesizer for gentle tabletop diorama Foley.
 * Strictly lazy: AudioContext is created only after user unmutes AND interacts.
 */
export class DioramaSound {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = true;
  private disposed = false;

  private rakeGain: GainNode | null = null;
  private rakeSource: AudioBufferSourceNode | null = null;
  private rakeFilter: BiquadFilterNode | null = null;

  private rainGain: GainNode | null = null;
  private rainSource: AudioBufferSourceNode | null = null;

  // Lazy Tone.js acoustic shimmer bus (imported strictly after user unmutes & interacts)
  private toneLoading = false;
  private toneReady = false;
  private toneModule: typeof import('tone') | null = null;
  private toneMaster: import('tone').Gain | null = null;
  private toneReverb: import('tone').Freeverb | null = null;
  private toneDelay: import('tone').FeedbackDelay | null = null;
  private toneCelesta: import('tone').PolySynth | null = null;
  private toneMarimba: import('tone').PolySynth | null = null;
  private lastClinkAt = 0;

  private ensureToneAcousticBus(): void {
    if (this.disposed || this.muted || this.toneReady || this.toneLoading || typeof window === 'undefined') {
      return;
    }
    this.toneLoading = true;
    import('tone')
      .then(async (Tone) => {
        if (this.disposed || this.muted) {
          this.toneLoading = false;
          return;
        }
        try {
          await Tone.start();
          if (this.disposed) {
            this.toneLoading = false;
            return;
          }
          const master = new Tone.Gain(0.24).toDestination();
          const reverb = new Tone.Freeverb({ roomSize: 0.62, dampening: 2600, wet: 0.36 }).connect(master);
          const delay = new Tone.FeedbackDelay({ delayTime: '8n', feedback: 0.18, wet: 0.14 }).connect(reverb);

          const celesta = new Tone.PolySynth(Tone.Synth, {
            oscillator: { type: 'sine' },
            envelope: { attack: 0.004, decay: 0.55, sustain: 0.02, release: 0.9 },
          }).connect(delay);

          const marimba = new Tone.PolySynth(Tone.Synth, {
            oscillator: { type: 'triangle' },
            envelope: { attack: 0.005, decay: 0.24, sustain: 0.01, release: 0.28 },
          }).connect(reverb);

          this.toneModule = Tone;
          this.toneMaster = master;
          this.toneReverb = reverb;
          this.toneDelay = delay;
          this.toneCelesta = celesta;
          this.toneMarimba = marimba;
          this.toneReady = true;
        } catch {
          // Graceful fallback to native Web Audio
        } finally {
          this.toneLoading = false;
        }
      })
      .catch(() => {
        this.toneLoading = false;
      });
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.disposed) return;

    if (muted) {
      this.setSandRake(false, 0);
      this.setRainAmbience(false, 0);
      if (this.toneMaster) {
        try {
          this.toneMaster.gain.value = 0;
        } catch {
          // ignore
        }
      }
      if (this.ctx && this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
    } else {
      if (this.toneMaster) {
        try {
          this.toneMaster.gain.value = 0.24;
        } catch {
          // ignore
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.disposed || this.muted || typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.ctx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer) return this.noiseBuffer;
    const length = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Soft pink-ish noise
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.14) * 1.4));
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  public playWoodPop(pitchIndex = 0): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const baseFreq =
      PENTATONIC_HZ[((pitchIndex % PENTATONIC_HZ.length) + PENTATONIC_HZ.length) % PENTATONIC_HZ.length];

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(baseFreq * 1.15, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.85, now + 0.09);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  }

  public playPentatonicChime(step = 0): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.ensureToneAcousticBus();
    const freq =
      PENTATONIC_HZ[((step % PENTATONIC_HZ.length) + PENTATONIC_HZ.length) % PENTATONIC_HZ.length];

    if (this.toneReady && this.toneCelesta && this.toneModule) {
      try {
        this.toneCelesta.triggerAttackRelease(freq, '0.45', undefined, 0.35);
        return;
      } catch {
        // fallback below
      }
    }

    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const harmonic = ctx.createOscillator();
    const gain = ctx.createGain();
    const hGain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    harmonic.type = 'sine';
    harmonic.frequency.setValueAtTime(freq * 2, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.09, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);

    hGain.gain.setValueAtTime(0.0001, now);
    hGain.gain.linearRampToValueAtTime(0.025, now + 0.01);
    hGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);

    osc.connect(gain);
    harmonic.connect(hGain);
    hGain.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    harmonic.start(now);
    osc.stop(now + 0.9);
    harmonic.stop(now + 0.4);
  }

  public playStoneTap(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    const base = 180 + Math.random() * 90;
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 0.48, now + 0.075);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.12, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.095);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  public playMistSpray(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const source = ctx.createBufferSource();
    source.buffer = this.getNoiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(4800, now);
    filter.Q.setValueAtTime(0.9, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.08, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);

    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    source.start(now, Math.random() * 0.5, 0.4);
  }

  public playSwitchClick(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(760, now);
    osc.frequency.exponentialRampToValueAtTime(280, now + 0.025);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1900, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.002);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.035);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.045);
  }

  public playBrassTick(accent = false): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const freq = accent ? 1650 : 1220;
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 0.55, now + 0.018);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(accent ? 0.055 : 0.032, now + 0.0015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.035);
  }

  public playCatMeow(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.11);
    osc.frequency.exponentialRampToValueAtTime(460, now + 0.36);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(980, now);
    filter.frequency.exponentialRampToValueAtTime(1400, now + 0.12);
    filter.frequency.exponentialRampToValueAtTime(820, now + 0.36);
    filter.Q.setValueAtTime(2.2, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.085, now + 0.045);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.39);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.42);
  }

  public playRatchetClick(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(2150, now);
    osc.frequency.exponentialRampToValueAtTime(680, now + 0.016);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.06, now + 0.0015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.028);
  }

  public playTrainWhistle(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Warm dual-tone brass steam whistle (root + slightly detuned fifth)
    const freqs = [392.0, 585.5, 493.88];
    const gains = [0.065, 0.05, 0.028];
    const master = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1450, now);

    master.gain.setValueAtTime(0.0001, now);
    master.gain.linearRampToValueAtTime(1, now + 0.07);
    master.gain.setValueAtTime(0.92, now + 0.42);
    master.gain.exponentialRampToValueAtTime(0.0001, now + 0.92);

    filter.connect(master);
    master.connect(ctx.destination);

    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = idx === 2 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(f * 0.97, now);
      osc.frequency.exponentialRampToValueAtTime(f, now + 0.08);
      osc.frequency.setValueAtTime(f, now + 0.52);
      osc.frequency.exponentialRampToValueAtTime(f * 0.96, now + 0.9);
      g.gain.value = gains[idx];
      osc.connect(g);
      g.connect(filter);
      osc.start(now);
      osc.stop(now + 0.95);
    });
  }

  public playGlassChime(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const tones = [1046.5, 1318.5, 1567.98, 2093.0];

    tones.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t0 = now + i * 0.045;
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.045 / (i * 0.35 + 1), t0 + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.72);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.76);
    });
  }

  public playSquish(intensity = 0.7): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const power = Math.max(0.25, Math.min(1.2, intensity));

    // Soft bouncy silicone wobble tone
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(160 + power * 60, now);
    osc.frequency.exponentialRampToValueAtTime(340 + power * 120, now + 0.055);
    osc.frequency.exponentialRampToValueAtTime(125, now + 0.22);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.095 * power, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.24);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.26);

    // Subtle soft air release puff
    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1600, now);
    filter.Q.setValueAtTime(1.4, now);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.linearRampToValueAtTime(0.032 * power, now + 0.02);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);
    src.connect(filter);
    filter.connect(nGain);
    nGain.connect(ctx.destination);
    src.start(now, Math.random() * 0.4, 0.16);
  }

  public playExplosion(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Punchy low-end cinematic boom (pleasant, never harsh)
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(145, now);
    sub.frequency.exponentialRampToValueAtTime(32, now + 0.48);
    subGain.gain.setValueAtTime(0.0001, now);
    subGain.gain.linearRampToValueAtTime(0.24, now + 0.012);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);
    sub.connect(subGain);
    subGain.connect(ctx.destination);
    sub.start(now);
    sub.stop(now + 0.68);

    // Filtered crackle burst
    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer(ctx);
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2600, now);
    lp.frequency.exponentialRampToValueAtTime(280, now + 0.55);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.0001, now);
    nGain.gain.linearRampToValueAtTime(0.16, now + 0.008);
    nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.58);
    src.connect(lp);
    lp.connect(nGain);
    nGain.connect(ctx.destination);
    src.start(now, Math.random() * 0.3, 0.62);
  }

  public playMagneticSnap(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const freqs = [330, 494, 659, 988];
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t0 = now + idx * 0.04;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(f * 0.85, t0);
      osc.frequency.exponentialRampToValueAtTime(f, t0 + 0.055);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.065, t0 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.3);
    });
  }

  public playMusicBoxNote(
    instrument: 'forest' | 'stream' | 'cottage' | 'terrace',
    step = 0
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.ensureToneAcousticBus();
    const scale = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25];
    const base = scale[((step % scale.length) + scale.length) % scale.length];

    if (this.toneReady && this.toneModule) {
      try {
        if (instrument === 'cottage' && this.toneCelesta) {
          this.toneCelesta.triggerAttackRelease(base * 2, '0.55', undefined, 0.28);
          return;
        }
        if ((instrument === 'forest' || instrument === 'terrace') && this.toneMarimba) {
          const noteFreq = instrument === 'terrace' ? base * 0.75 : base;
          this.toneMarimba.triggerAttackRelease(noteFreq, '0.32', undefined, 0.36);
          return;
        }
      } catch {
        // fallback to Web Audio below
      }
    }

    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    if (instrument === 'forest') {
      // Warm wooden marimba
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(base, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.08, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
    } else if (instrument === 'stream') {
      // Liquid water droplet plink
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base * 1.15, now);
      osc.frequency.exponentialRampToValueAtTime(base * 1.75, now + 0.09);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.065, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    } else if (instrument === 'cottage') {
      // Sparkling music box celesta
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base * 2, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.055, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);
    } else {
      // Soft plucked koto terrace
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(base * 0.75, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.07, now + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);
    }

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.9);
  }

  public playWaterPlop(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(290, now);
    osc.frequency.exponentialRampToValueAtTime(620, now + 0.07);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.08, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  /**
   * Crisp horological brass/steel clink for Rapier3D physics impacts (rate-limited).
   */
  public playMetalClink(intensity = 0.6): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const nowMs = performance.now();
    if (nowMs - this.lastClinkAt < 58) return;
    this.lastClinkAt = nowMs;

    const clamped = Math.max(0.12, Math.min(1.0, intensity));
    const now = ctx.currentTime;
    const base = 1150 + Math.random() * 680;
    const partials = [1, 2.71, 4.18];

    partials.forEach((ratio, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = idx === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(base * ratio, now);
      const amp = (idx === 0 ? 0.055 : 0.025 / idx) * clamped;
      const dur = idx === 0 ? 0.22 : 0.11;
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(amp, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    });
  }

  /**
   * Warm two-note wooden kalimba chirp when clicking a miniature figurine.
   */
  public playPersonGreet(variant = 0): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.ensureToneAcousticBus();
    const pairs: Array<[number, number]> = [
      [523.25, 659.25],
      [440.0, 587.33],
      [392.0, 523.25],
      [493.88, 659.25],
    ];
    const [f1, f2] = pairs[Math.abs(variant) % pairs.length];

    if (this.toneReady && this.toneMarimba && this.toneModule) {
      try {
        const t = this.toneModule.now();
        this.toneMarimba.triggerAttackRelease(f1, '0.12', t, 0.32);
        this.toneMarimba.triggerAttackRelease(f2, '0.18', t + 0.075, 0.34);
        return;
      } catch {
        // fallback below
      }
    }

    const now = ctx.currentTime;
    [f1, f2].forEach((freq, i) => {
      const t0 = now + i * 0.075;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(0.075, t0 + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.2);
    });
  }

  /**
   * Warm low-passed lo-fi kick thump or crisp woodblock rimshot for hex-island windmill hexes.
   */
  public playLoFiDrum(kind: 'kick' | 'rim'): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    if (kind === 'kick') {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(132, now);
      osc.frequency.exponentialRampToValueAtTime(46, now + 0.14);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.18, now + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.22);
    } else {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1480;
      filter.Q.value = 3.2;
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(920, now);
      osc.frequency.exponentialRampToValueAtTime(620, now + 0.045);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.11, now + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.09);
    }
  }

  /**
   * Lush warm pentatonic triad pad chord for hex-island firefly shrine hexes.
   */
  public playWarmChord(step = 0): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.ensureToneAcousticBus();
    const chords: Array<[number, number, number]> = [
      [261.63, 329.63, 392.0], // C major
      [293.66, 392.0, 440.0], // Dsus
      [329.63, 392.0, 493.88], // Em
      [220.0, 261.63, 329.63], // Am
    ];
    const triad = chords[Math.abs(step) % chords.length];

    if (this.toneReady && this.toneCelesta && this.toneModule) {
      try {
        this.toneCelesta.triggerAttackRelease(triad, '1.2', undefined, 0.16);
        return;
      } catch {
        // fallback below
      }
    }

    const now = ctx.currentTime;
    triad.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i === 1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.036, now + 0.09);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 1.4);
    });
  }

  /**
   * Crisp rate-limited porcelain clink/tinkle harmonics for ceramic impacts.
   */
  public playCeramicShatter(intensity = 0.7): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const nowMs = performance.now();
    if (nowMs - this.lastClinkAt < 62) return;
    this.lastClinkAt = nowMs;

    const clamped = Math.max(0.15, Math.min(1.0, intensity));
    const now = ctx.currentTime;
    const freqs = [2450, 3180, 4210, 5120];
    freqs.forEach((base, idx) => {
      const t0 = now + idx * 0.012;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base * (0.94 + Math.random() * 0.12), t0);
      const amp = (0.042 / (idx * 0.45 + 1)) * clamped;
      const dur = 0.09 + Math.random() * 0.09;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(amp, t0 + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    });
  }

  public setSandRake(active: boolean, intensity = 0.5): void {
    if (this.disposed) return;
    if (!active || this.muted) {
      if (this.rakeGain && this.ctx) {
        this.rakeGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
      }
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx) return;

    if (!this.rakeSource || !this.rakeGain || !this.rakeFilter) {
      const source = ctx.createBufferSource();
      source.buffer = this.getNoiseBuffer(ctx);
      source.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1800;
      filter.Q.value = 1.2;

      const gain = ctx.createGain();
      gain.gain.value = 0;

      source.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      source.start();

      this.rakeSource = source;
      this.rakeFilter = filter;
      this.rakeGain = gain;
    }

    const target = Math.max(0.01, Math.min(0.08, intensity * 0.07));
    this.rakeFilter.frequency.setTargetAtTime(
      1400 + Math.min(1, intensity) * 1400,
      ctx.currentTime,
      0.04
    );
    this.rakeGain.gain.setTargetAtTime(target, ctx.currentTime, 0.03);
  }

  public setRainAmbience(active: boolean, volume = 0.055): void {
    if (this.disposed) return;
    if (!active || this.muted) {
      if (this.rainGain && this.ctx) {
        this.rainGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
      }
      return;
    }

    const ctx = this.ensureContext();
    if (!ctx) return;

    if (!this.rainSource || !this.rainGain) {
      const source = ctx.createBufferSource();
      source.buffer = this.getNoiseBuffer(ctx);
      source.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 2100;

      const gain = ctx.createGain();
      gain.gain.value = 0;

      source.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      source.start();

      this.rainSource = source;
      this.rainGain = gain;
    }

    this.rainGain.gain.setTargetAtTime(volume, ctx.currentTime, 0.12);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try {
      this.rakeSource?.stop();
      this.rakeSource?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.rainSource?.stop();
      this.rainSource?.disconnect();
    } catch {
      // ignore
    }
    this.rakeSource = null;
    this.rakeGain = null;
    this.rakeFilter = null;
    this.rainSource = null;
    this.rainGain = null;
    try {
      this.toneCelesta?.dispose();
      this.toneMarimba?.dispose();
      this.toneDelay?.dispose();
      this.toneReverb?.dispose();
      this.toneMaster?.dispose();
    } catch {
      // ignore
    }
    this.toneCelesta = null;
    this.toneMarimba = null;
    this.toneDelay = null;
    this.toneReverb = null;
    this.toneMaster = null;
    this.toneModule = null;
    this.toneReady = false;
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.noiseBuffer = null;
  }
}
