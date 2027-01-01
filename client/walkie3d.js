// 3D holographic walkie-talkie (Three.js), moved from xrhands.html.
// Glowing rims, faint faces, rolling scan bands. The part inside your fist is a faint "ghost".
export function buildWalkie3D(THREE, canvas) {
    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    renderer.setPixelRatio(1);                     // 1x is plenty, and easy on integrated graphics
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 16 / 9, 1, 20000);

    // shared holographic material settings
    const U = { uTime: { value: 0 }, uOpacity: { value: 1 }, uBoost: { value: 0 } };
    const holo = (local = 1) => new THREE.ShaderMaterial({
        uniforms: { uTime: U.uTime, uOpacity: U.uOpacity, uBoost: U.uBoost, uLocal: { value: local } },
        vertexShader: `
            varying vec3 vN; varying vec3 vV; varying float vY;
            void main() {
                vec4 mv = modelViewMatrix * vec4(position, 1.0);
                vN = normalize(normalMatrix * normal);
                vV = -mv.xyz;
                vY = mv.y;
                gl_Position = projectionMatrix * mv;
            }`,
        fragmentShader: `
            uniform float uTime; uniform float uOpacity; uniform float uBoost; uniform float uLocal;
            varying vec3 vN; varying vec3 vV; varying float vY;
            void main() {
                float facing = abs(dot(normalize(vN), normalize(vV)));
                float rim = pow(1.0 - facing, 2.2);
                float light = max(0.0, dot(normalize(vN), normalize(vec3(-0.4, 0.8, 0.6))));
                float scan = 0.7 + 0.3 * sin(vY * 0.12 - uTime * (4.0 + 6.0 * uBoost));
                vec3 sea = vec3(0.247, 0.878, 0.722);
                vec3 hot = vec3(0.78, 1.0, 0.94);
                vec3 col = (sea * (0.18 + 0.35 * light) + hot * rim) * scan * (1.0 + 0.6 * uBoost);
                gl_FragColor = vec4(col, (0.1 + 0.25 * light + rim) * uOpacity * uLocal);
            }`,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    const lineMat = new THREE.LineBasicMaterial({ color: 0xc8fff0, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false });
    const glow = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false });

    // rounded box: a rounded rectangle pushed out into 3D with beveled edges
    function roundedBox(w, h, d, r) {
        const s = new THREE.Shape(), x = -w / 2, y = -h / 2;
        s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
        s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
        s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
        const g = new THREE.ExtrudeGeometry(s, { depth: d - 0.04, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 3, curveSegments: 6 });
        g.translate(0, 0, -(d - 0.04) / 2);
        return g;
    }
    function part(parent, geo, mat, pos, edges = true) {
        const m = new THREE.Mesh(geo, mat);
        m.position.set(...pos);
        parent.add(m);
        if (edges) {
            const l = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), lineMat);
            l.position.copy(m.position);
            parent.add(l);
        }
        return m;
    }

    // model units: 1 = your palm width. y runs up the radio; y = 0 is your index knuckle.
    const radio = new THREE.Group();
    radio.rotation.order = 'ZYX';
    scene.add(radio);
    const FRONT = 0.165;

    // top section (above your hand)
    part(radio, roundedBox(0.6, 0.85, 0.28, 0.08), holo(), [0, 0.675, 0]);
    // screen: a live canvas texture
    const scr = document.createElement('canvas');
    scr.width = 256; scr.height = 200;
    const sctx = scr.getContext('2d');
    const screenTex = new THREE.CanvasTexture(scr);
    const screenMat = new THREE.MeshBasicMaterial({ map: screenTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    part(radio, new THREE.PlaneGeometry(0.46, 0.36), screenMat, [0, 0.8, FRONT]);
    // keypad row under the screen
    for (const x of [-0.13, 0, 0.13]) part(radio, new THREE.BoxGeometry(0.09, 0.045, 0.02), holo(0.9), [x, 0.53, FRONT - 0.005]);
    // status light
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.028, 12, 8), glow(0xc8fff0, 0.8));
    led.position.set(-0.2, 0.38, FRONT);
    radio.add(led);
    // volume knob on top
    part(radio, new THREE.CylinderGeometry(0.055, 0.055, 0.07, 20), holo(), [-0.15, 1.135, 0]);
    // antenna: collar + rod + glowing tip (grows in when it appears)
    part(radio, new THREE.CylinderGeometry(0.065, 0.065, 0.08, 20), holo(), [0.16, 1.14, 0]);
    const antenna = new THREE.Group();
    antenna.position.set(0.16, 1.18, 0);
    radio.add(antenna);
    const rodGeo = new THREE.CylinderGeometry(0.022, 0.032, 0.8, 12);
    rodGeo.translate(0, 0.4, 0);
    part(antenna, rodGeo, holo(), [0, 0, 0], false);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.05, 16, 10), glow(0xc8fff0, 0.9));
    tip.position.set(0, 0.8, 0);
    antenna.add(tip);
    // transmit rings around the antenna tip
    const rings = [0, 1, 2].map(() => {
        const r = new THREE.Mesh(new THREE.TorusGeometry(0.12, 0.006, 6, 40), glow(0xc8fff0, 0));
        radio.add(r);
        return r;
    });
    // push-to-talk button on the side, where your thumb presses
    const pttMat = glow(0x3fe0b8, 0.25);
    part(radio, roundedBox(0.06, 0.24, 0.12, 0.02), pttMat, [0.33, 0.12, 0]);

    // middle section: inside your fist, drawn as a faint ghost (stretched to fit your grip)
    const ghost = part(radio, roundedBox(0.58, 1, 0.26, 0.06), holo(0.18), [0, 0, 0], false);

    // bottom section (below your pinky) with the speaker grille
    const bottom = new THREE.Group();
    radio.add(bottom);
    part(bottom, roundedBox(0.6, 0.42, 0.28, 0.08), holo(), [0, -0.41, 0]);
    const grille = [0, 1, 2, 3].map(i => {
        const g = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.022, 0.02), glow(0xc8fff0, 0.5));
        g.position.set(0, -0.27 - i * 0.075, FRONT - 0.005);
        bottom.add(g);
        return g;
    });

    // the little screen: status, channel, signal bars, and the sound wave while talking
    function drawScreen(pressed, t, waveAt, txSecs) {
        const w = scr.width, h = scr.height;
        sctx.clearRect(0, 0, w, h);
        sctx.strokeStyle = 'rgba(200,255,240,0.9)'; sctx.lineWidth = 3;
        sctx.strokeRect(4, 4, w - 8, h - 8);
        sctx.fillStyle = `rgba(63,224,184,${pressed ? 0.22 : 0.1})`; sctx.fillRect(4, 4, w - 8, h - 8);
        sctx.fillStyle = 'rgba(200,255,240,0.95)';
        sctx.font = '600 26px Orbitron, system-ui'; sctx.textBaseline = 'top'; sctx.textAlign = 'left';
        sctx.fillText('MILO', 16, 14);
        sctx.font = '400 18px Orbitron, system-ui'; sctx.textAlign = 'right';
        sctx.fillText('CH 01', w - 16, 18);
        for (let i = 0; i < 4; i++) {
            const on = pressed || i < 3;
            sctx.fillStyle = `rgba(200,255,240,${on ? 0.9 : 0.25})`;
            sctx.fillRect(w - 60 + i * 11, 70 - i * 8, 7, 12 + i * 8);
        }
        sctx.textAlign = 'left';
        sctx.font = '600 22px Orbitron, system-ui';
        sctx.fillStyle = `rgba(200,255,240,${pressed ? (Math.sin(t / 120) > -0.3 ? 1 : 0.5) : 0.8})`;
        sctx.fillText(pressed ? `TX ${txSecs}s` : 'STANDBY', 16, 58);
        sctx.beginPath();
        const n = 60, baseY = 145;
        for (let i = 0; i <= n; i++) {
            const f = i / n;
            const v = pressed ? waveAt(f, t) : 0.04 * Math.sin(f * 20 + t / 300);
            const x = 16 + f * (w - 32), y = baseY - v * 42;
            i ? sctx.lineTo(x, y) : sctx.moveTo(x, y);
        }
        sctx.strokeStyle = 'rgba(200,255,240,1)'; sctx.lineWidth = 3; sctx.stroke();
        screenTex.needsUpdate = true;
    }

    let size = '', boost = 0;
    return {
        // top / bottom: the two grip points on screen (pixels); pw: palm width in pixels;
        // side: how much your hand is turned (-1..1); build: 0 -> 1 as it appears;
        // flip: 1 = thumb on the "right" of the grip line, -1 = mirrored (e.g. left hand)
        draw({ W, H, top, bottom: bot, pw, side, build, pressed, t, waveAt, txSecs, flip }) {
            if (size !== W + 'x' + H) { renderer.setSize(W, H, false); size = W + 'x' + H; }
            camera.aspect = W / H;
            camera.position.set(0, 0, (H / 2) / Math.tan(camera.fov * Math.PI / 360));   // 1 unit = 1 pixel at depth 0
            camera.updateProjectionMatrix();
            const a = { x: top.x - W / 2, y: H / 2 - top.y };
            const b = { x: bot.x - W / 2, y: H / 2 - bot.y };
            const L = Math.max(0.3, Math.hypot(a.x - b.x, a.y - b.y) / pw);   // grip length in palm widths
            radio.position.set(a.x, a.y, 0);
            radio.scale.set(pw * flip, pw, pw);                                // negative x = mirrored model
            radio.rotation.set(-0.12, side * 0.7, Math.atan2(-(a.x - b.x), a.y - b.y));
            bottom.position.y = -L;
            ghost.position.y = (0.25 + (-L - 0.2)) / 2;
            ghost.scale.y = L + 0.45;
            antenna.scale.y = Math.max(0.01, build);
            boost += ((pressed ? 1 : 0) - boost) * 0.2;
            U.uTime.value = t / 1000;
            U.uOpacity.value = build;
            U.uBoost.value = boost;
            led.material.color.set(pressed ? 0xff7a5a : 0xc8fff0);
            led.material.opacity = build * (pressed ? 1 : (Math.sin(t / 250) > 0 ? 0.85 : 0.2));
            pttMat.opacity = build * (0.25 + 0.65 * boost);
            grille.forEach((g, i) => { g.material.opacity = build * (0.35 + 0.35 * Math.abs(Math.sin(t / 180 + i * 0.9)) * (0.4 + boost)); });
            const tipY = 1.18 + 0.8 * Math.max(0.01, build);
            rings.forEach((r, i) => {
                const ph = (t / 700 + i / 3) % 1;
                r.position.set(0.16, tipY, 0);
                r.scale.setScalar(1 + ph * 3.5);
                r.material.opacity = boost * (1 - ph) * 0.8 * build;
            });
            tip.material.opacity = build * (0.6 + 0.4 * boost);
            drawScreen(pressed, t, waveAt, txSecs);
            radio.visible = true;
            renderer.render(scene, camera);
        },
        hide() {
            if (!radio.visible) return;
            radio.visible = false;
            renderer.render(scene, camera);   // one last render to clear it off the canvas
        },
    };
}