// ---------- One Euro filter: smooths jitter but stays responsive when you move fast ----------
// prefix 'HUB', 'WALKIE' or 'CURSOR': reads TUNING.<prefix>_MIN_CUTOFF and _BETA every time, so the sliders work live
import { TUNING } from "./tuning.js";

export class OneEuro {
    constructor(prefix, dCutoff = 1.0) {
        this.prefix = prefix; this.dCutoff = dCutoff;
        this.x = null; this.dx = 0; this.t = null;
    }
    alpha(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
    filter(value, tMs) {
        if (this.x === null) { this.x = value; this.t = tMs; return value; }
        const minCutoff = TUNING[this.prefix + '_MIN_CUTOFF'], beta = TUNING[this.prefix + '_BETA'];
        const dt = Math.max(1e-3, (tMs - this.t) / 1000);
        this.t = tMs;
        const dx = (value - this.x) / dt;
        this.dx += this.alpha(this.dCutoff, dt) * (dx - this.dx);
        const cutoff = minCutoff + beta * Math.abs(this.dx);
        this.x += this.alpha(cutoff, dt) * (value - this.x);
        return this.x;
    }
    reset() { this.x = null; this.dx = 0; }
}
