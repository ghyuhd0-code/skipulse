/**
 * SkiPulse Voice Assistant (Native iOS Bridge + Web Speech Fallback)
 *
 * - Supports both Native iOS (`SkiSensors` Capacitor plugin with AVSpeechSynthesizer,
 *   Audio Ducking over AirPods music, and on-device SFSpeechRecognizer) AND Web Speech API!
 * - Single wake-word flow: "Старт" -> audible chime -> spoken starting threshold (e.g. "30",
 *   or down to "2" / "3" when testing on foot!) -> silent below threshold -> announces
 *   every +stepKmh (1, 5, or 10 km/h) with speech coalescing so fast ski acceleration never lags!
 */

const RU_ONES = {
  ноль: 0, один: 1, одна: 1, два: 2, две: 2, три: 3, четыре: 4,
  пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
};

const RU_TEENS = {
  десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14,
  пятнадцать: 15, шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19,
};

const RU_TENS = {
  двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50,
  шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90,
};

/**
 * Extracts a spoken number (2..150) from Russian transcript or digits.
 */
export function parseRussianNumber(text) {
  if (!text) return null;
  const clean = text.toLowerCase().replace(/ё/g, 'е').trim();

  const digitMatch = clean.match(/\b(\d{1,3})\b/);
  if (digitMatch) {
    const val = parseInt(digitMatch[1], 10);
    if (val >= 2 && val <= 150) return val;
  }

  const words = clean.split(/[\s,.;:!?-]+/).filter(Boolean);
  let total = 0;
  let found = false;

  for (const w of words) {
    if (w === 'сто') {
      total += 100;
      found = true;
    } else if (RU_TENS[w] !== undefined) {
      total += RU_TENS[w];
      found = true;
    } else if (RU_TEENS[w] !== undefined) {
      total += RU_TEENS[w];
      found = true;
    } else if (RU_ONES[w] !== undefined) {
      total += RU_ONES[w];
      found = true;
    }
  }

  if (found && total >= 2 && total <= 150) {
    return total;
  }
  return null;
}

export class SkiVoiceEngine {
  constructor(options = {}) {
    this.options = {
      ttsEnabled: false,
      startThresholdKmh: 30,
      stepKmh: 5,              // 1, 5, or 10 km/h
      hysteresisKmh: 2.5,
      style: 'short',          // 'short' | 'detailed'
      speechRate: 1.08,
      nativeBridge: null,      // SkiNativeBridge instance (for iOS .ipa)
      onSpoken: null,
      onWakeStart: null,
      onThresholdSet: null,
      onListenState: null,
      ...options,
    };

    this.announcedLevels = new Set();
    this.ruVoice = null;
    this.audioCtx = null;

    this.recognition = null;
    this.isListening = false;
    this._shouldKeepListening = false;
    this.awaitingNumber = false;
    this._awaitTimeout = null;
    this.voiceAlertsArmed = false;
    this._lastWakeTimestamp = 0;

    this._initVoices();
  }

  _initVoices() {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const pickVoice = () => {
      const voices = window.speechSynthesis.getVoices() || [];
      this.ruVoice =
        voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('ru') && v.localService) ||
        voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('ru')) ||
        null;
    };
    pickVoice();
    window.speechSynthesis.onvoiceschanged = pickVoice;
  }

  updateOptions(partial) {
    this.options = { ...this.options, ...partial };
    if (partial.startThresholdKmh !== undefined || partial.stepKmh !== undefined) {
      this.announcedLevels.clear();
    }
    if (partial.ttsEnabled !== undefined) {
      this.voiceAlertsArmed = partial.ttsEnabled;
    }
  }

  resetRunState() {
    this.announcedLevels.clear();
  }

  playChime(kind = 'listen') {
    const bridge = this.options.nativeBridge;
    if (bridge && bridge.isNative) {
      bridge.playChime(kind);
      return;
    }

    if (typeof window === 'undefined') return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!this.audioCtx) this.audioCtx = new AudioCtx();
      if (this.audioCtx.state === 'suspended') this.audioCtx.resume();

      const now = this.audioCtx.currentTime;
      const notes =
        kind === 'confirm'
          ? [
              { freq: 659.25, start: 0, dur: 0.12 },
              { freq: 880.0, start: 0.1, dur: 0.18 },
            ]
          : [
              { freq: 523.25, start: 0, dur: 0.11 },
              { freq: 783.99, start: 0.09, dur: 0.18 },
            ];

      for (const n of notes) {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.freq, now + n.start);

        gain.gain.setValueAtTime(0.001, now + n.start);
        gain.gain.exponentialRampToValueAtTime(0.22, now + n.start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + n.start + n.dur);

        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start(now + n.start);
        osc.stop(now + n.start + n.dur + 0.02);
      }
    } catch { /* ignore */ }
  }

  speak(text, kind = 'info', forceSpeak = false) {
    if (this.options.onSpoken) {
      this.options.onSpoken(text, kind);
    }

    if (!forceSpeak && !this.voiceAlertsArmed) return;

    const bridge = this.options.nativeBridge;
    if (bridge && bridge.isNative) {
      bridge.speak(text, this.options.speechRate);
      return;
    }

    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      // Cancel stale utterance so fast ski acceleration always speaks the latest speed immediately
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = 'ru-RU';
      if (this.ruVoice) utter.voice = this.ruVoice;
      utter.rate = this.options.speechRate;
      window.speechSynthesis.speak(utter);
    } catch { /* ignore */ }
  }

  processTelemetry(snapshot, { isFastForward = false } = {}) {
    if (!this.voiceAlertsArmed || isFastForward) return;

    const spd = snapshot.currentSpeedKmh;
    const base = Math.max(2, this.options.startThresholdKmh);
    const step = Math.max(1, this.options.stepKmh);
    const hyst = Math.max(0.45, Math.min(step * 0.55, this.options.hysteresisKmh));

    for (const level of Array.from(this.announcedLevels)) {
      if (spd < level - hyst) {
        this.announcedLevels.delete(level);
      }
    }

    if (spd < base) return;

    const stepsAbove = Math.floor((spd - base) / step);
    const targetLevel = base + stepsAbove * step;

    if (!this.announcedLevels.has(targetLevel)) {
      // Coalesce all skipped intermediate levels on rapid chute acceleration!
      for (let lvl = base; lvl <= targetLevel; lvl += step) {
        this.announcedLevels.add(lvl);
      }
      const phrase =
        this.options.style === 'detailed'
          ? `Вы едете ${targetLevel} километров в час`
          : `${targetLevel}`;
      this.speak(phrase, 'milestone', false);
    }
  }

  // ---------------- Wake-Word Listening (Native iOS + Web Fallback) ----------------

  async startListening() {
    const bridge = this.options.nativeBridge;
    if (bridge && bridge.isNative) {
      const ok = await bridge.startVoiceWake((transcript, isFinal) => {
        if (isFinal || this.awaitingNumber) {
          this.handleVoiceInput(transcript);
        }
      });
      this.isListening = ok;
      if (this.options.onListenState) {
        this.options.onListenState(
          ok ? 'wake' : 'off',
          ok ? 'Скажите «Старт» в наушники' : 'Разрешите доступ к микрофону и речи в Настройках iOS'
        );
      }
      return ok;
    }

    if (typeof window === 'undefined' || !(window.SpeechRecognition || window.webkitSpeechRecognition)) {
      if (this.options.onListenState) {
        this.options.onListenState('off', 'Микрофон недоступен в этом браузере');
      }
      return false;
    }

    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!this.recognition) {
      this.recognition = new SpeechRec();
      this.recognition.lang = 'ru-RU';
      this.recognition.continuous = true;
      this.recognition.interimResults = false;

      this.recognition.onstart = () => {
        this.isListening = true;
        if (this.options.onListenState) {
          this.options.onListenState(
            this.awaitingNumber ? 'awaiting_number' : 'wake',
            this.awaitingNumber
              ? 'Слушаю число порога (например, «30»)...'
              : 'Скажите «Старт» для настройки озвучки'
          );
        }
      };

      this.recognition.onresult = (event) => {
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) {
            const transcript = event.results[i][0].transcript.trim();
            this.handleVoiceInput(transcript);
          }
        }
      };

      this.recognition.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          this._shouldKeepListening = false;
          this.isListening = false;
          this._clearAwaitNumber();
          if (this.options.onListenState) {
            this.options.onListenState('off', 'Доступ к микрофону запрещён');
          }
        }
      };

      this.recognition.onend = () => {
        this.isListening = false;
        if (this._shouldKeepListening) {
          setTimeout(() => {
            if (this._shouldKeepListening) {
              try { this.recognition.start(); } catch { /* ignore */ }
            }
          }, 300);
        } else if (this.options.onListenState) {
          this.options.onListenState('off', 'Голос выключен');
        }
      };
    }

    this._shouldKeepListening = true;
    try {
      this.recognition.start();
      return true;
    } catch {
      return false;
    }
  }

  stopListening() {
    this._shouldKeepListening = false;
    this._clearAwaitNumber();

    const bridge = this.options.nativeBridge;
    if (bridge && bridge.isNative) {
      bridge.stopVoiceWake();
    } else if (this.recognition && this.isListening) {
      try { this.recognition.stop(); } catch { /* ignore */ }
    }

    this.isListening = false;
    if (this.options.onListenState) {
      this.options.onListenState('off', 'Голос выключен');
    }
  }

  handleVoiceInput(rawText) {
    const text = (rawText || '').trim().toLowerCase();
    if (!text) return;

    const now = Date.now();
    const hasStart = /(старт|start)/.test(text);

    if (hasStart && !this.awaitingNumber && now - this._lastWakeTimestamp > 1200) {
      this._lastWakeTimestamp = now;
      this.playChime('listen');

      const afterStart = text.replace(/.*?(старт|start)/, '').trim();
      const inlineNum = parseRussianNumber(afterStart);
      if (inlineNum !== null) {
        this._applySpokenThreshold(inlineNum);
        return;
      }

      this.awaitingNumber = true;
      if (this._awaitTimeout) clearTimeout(this._awaitTimeout);
      if (this.options.onWakeStart) this.options.onWakeStart();
      if (this.options.onListenState) {
        this.options.onListenState('awaiting_number', '🔔 Слушаю! Назовите число (например, «30»)');
      }

      this._awaitTimeout = setTimeout(() => {
        if (this.awaitingNumber) {
          this.awaitingNumber = false;
          if (this.options.onListenState) {
            this.options.onListenState(
              this.isListening ? 'wake' : 'off',
              this.isListening ? 'Скажите «Старт»' : 'Голос выключен'
            );
          }
        }
      }, 10000);
      return;
    }

    if (this.awaitingNumber) {
      const num = parseRussianNumber(text);
      if (num !== null) {
        this._applySpokenThreshold(num);
      }
    }
  }

  _applySpokenThreshold(thresholdKmh) {
    this._clearAwaitNumber();
    this.options.startThresholdKmh = thresholdKmh;
    this.options.ttsEnabled = true;
    this.voiceAlertsArmed = true;
    this.announcedLevels.clear();

    this.playChime('confirm');
    const step = this.options.stepKmh;
    this.speak(`Озвучка с ${thresholdKmh}, шаг ${step}`, 'command', true);

    if (this.options.onThresholdSet) {
      this.options.onThresholdSet(thresholdKmh);
    }
    if (this.options.onListenState) {
      this.options.onListenState(
        this.isListening ? 'wake' : 'off',
        `Озвучка с ${thresholdKmh} км/ч (+${step})`
      );
    }
  }

  _clearAwaitNumber() {
    this.awaitingNumber = false;
    if (this._awaitTimeout) {
      clearTimeout(this._awaitTimeout);
      this._awaitTimeout = null;
    }
  }
}
