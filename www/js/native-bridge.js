/**
 * SkiPulse Native iOS Bridge (Capacitor <-> Swift `SkiSensorsPlugin`)
 *
 * Automatically detects whether SkiPulse is running as a native iOS `.ipa` app
 * on iPhone (via Capacitor) or in a desktop/mobile web browser.
 * When native, routes GPS + CMAltimeter Barometer, Background Audio Ducking TTS,
 * On-Device Speech Recognition, Chimes, Taptic Haptics, and Screen Wake Lock
 * directly to `SkiSensorsPlugin.swift`.
 */

export class SkiNativeBridge {
  constructor() {
    this.plugin = null;
    this.isNative = false;
    this.isMobileApp = false;
    this._telemetrySub = null;
    this._voiceSub = null;

    this._detectNative();
  }

  _detectNative() {
    if (typeof window === 'undefined') return;
    const cap = window.Capacitor;
    if (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) {
      this.isMobileApp = true;
      const plugins = cap.Plugins || {};
      if (plugins.SkiSensors) {
        this.plugin = plugins.SkiSensors;
        this.isNative = true;
      }
    }
  }

  async startTracking(onSample, onError) {
    if (!this.isNative || !this.plugin) return false;
    try {
      await this.stopTracking();
      this._telemetrySub = await this.plugin.addListener('telemetrySample', (data) => {
        if (onSample && data) onSample(data);
      });
      await this.plugin.startTracking();
      return true;
    } catch (err) {
      if (onError) onError(err?.message || 'Ошибка доступа к датчикам iOS');
      return false;
    }
  }

  async stopTracking() {
    if (!this.isNative || !this.plugin) return;
    try {
      if (this._telemetrySub && typeof this._telemetrySub.remove === 'function') {
        await this._telemetrySub.remove();
      }
      this._telemetrySub = null;
      await this.plugin.stopTracking();
    } catch { /* ignore */ }
  }

  async speak(text, rate = 1.05) {
    if (!this.isNative || !this.plugin) return;
    try {
      // iOS AVSpeechUtterance rate: 0.5 is normal default (~1.0x)
      const iosRate = Math.max(0.42, Math.min(0.62, 0.5 * rate));
      await this.plugin.speak({ text, rate: iosRate });
    } catch { /* ignore */ }
  }

  async playChime(kind = 'listen') {
    if (!this.isNative || !this.plugin) return;
    try {
      await this.plugin.playChime({ kind });
    } catch { /* ignore */ }
  }

  async startVoiceWake(onTranscript) {
    if (!this.isNative || !this.plugin) return false;
    try {
      await this.stopVoiceWake();
      this._voiceSub = await this.plugin.addListener('voiceTranscript', (ev) => {
        if (onTranscript && ev && ev.text) {
          onTranscript(ev.text, Boolean(ev.isFinal));
        }
      });
      const res = await this.plugin.startVoiceWake();
      return Boolean(res && res.started !== false);
    } catch {
      return false;
    }
  }

  async stopVoiceWake() {
    if (!this.isNative || !this.plugin) return;
    try {
      if (this._voiceSub && typeof this._voiceSub.remove === 'function') {
        await this._voiceSub.remove();
      }
      this._voiceSub = null;
      await this.plugin.stopVoiceWake();
    } catch { /* ignore */ }
  }

  async haptic(style = 'medium') {
    if (!this.isNative || !this.plugin) return;
    try {
      await this.plugin.haptic({ style });
    } catch { /* ignore */ }
  }

  async setKeepScreenOn(enabled) {
    if (!this.isNative || !this.plugin) return;
    try {
      await this.plugin.setKeepScreenOn({ enabled: Boolean(enabled) });
    } catch { /* ignore */ }
  }
}
