/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Plays a pleasant, high-quality synthesized notification chime
 * using the Web Audio API. This avoids loading external audio assets
 * and ensures instant, robust playback across devices.
 */
export function playSuccessSound() {
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;
    
    const ctx = new AudioContextClass();
    const now = ctx.currentTime;

    // --- Note 1: First high tone ---
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(880, now); // A5 note (crystal clear chime)
    
    gain1.gain.setValueAtTime(0, now);
    gain1.gain.linearRampToValueAtTime(0.15, now + 0.04);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.35); // quick smooth decay
    
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    
    // --- Note 2: Second higher tone (arpeggio style) ---
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(1174.66, now + 0.08); // D6 note (adds high-end magic)
    
    gain2.gain.setValueAtTime(0, now + 0.08);
    gain2.gain.linearRampToValueAtTime(0.12, now + 0.12);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.5); // slightly longer decay
    
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    
    // --- Note 3: Third resolution tone ---
    const osc3 = ctx.createOscillator();
    const gain3 = ctx.createGain();
    
    osc3.type = 'sine';
    osc3.frequency.setValueAtTime(1318.51, now + 0.16); // E6 note (beautiful resolve)
    
    gain3.gain.setValueAtTime(0, now + 0.16);
    gain3.gain.linearRampToValueAtTime(0.12, now + 0.2);
    gain3.gain.exponentialRampToValueAtTime(0.001, now + 0.8); // soft sparkling tail
    
    osc3.connect(gain3);
    gain3.connect(ctx.destination);
    
    // Start/Stop scheduling
    osc1.start(now);
    osc1.stop(now + 0.4);
    
    osc2.start(now + 0.08);
    osc2.stop(now + 0.5);
    
    osc3.start(now + 0.16);
    osc3.stop(now + 0.8);
  } catch (error) {
    console.warn("Could not play synthesized success chime:", error);
  }
}
