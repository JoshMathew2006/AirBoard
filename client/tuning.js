// Every gesture number in one place. Change a value, save, and the mirror reloads.
// Measurements are in "palm widths" (distance from the index knuckle to the pinky
// knuckle), so they work at any distance from the camera.

export const TUNING = {

    // ---------- Hub: open ----------
    BUNCH_AT: 0.30,        // fingertips count as "together" below this. Higher = easier to arm
    FULL_AT: 0.55,         // fingers count as fully spread at this. Lower = opens with a smaller spread
    HOLD_MS: 700,          // how long to hold the fingertips together to arm (ms)
    BUNCH_GRACE_MS: 250,   // while arming, fingertips can slip apart this long without starting over (ms)
    BUNCH_SMOOTH: 0.5,     // smooths the fingertip reading: 0 = off, 0.8 = heavy. Higher = steadier, slightly slower
    DISARM_MS: 1500,       // armed but not spreading for this long = give up (ms)
    STRAIGHT_RATIO: 1.6,   // a finger counts as straight if its tip is this many times farther
                           // from the wrist than its knuckle. Lower = counts as straight more easily

    // ---------- Hub: select ----------
    FAN_CLOSE: 5,          // fingers squeezed together below this angle (degrees) = select
    FAN_FRAMES: 3,         // the squeeze must last this many camera frames (stops misfires)
    DEAD_ZONE: 0.35,       // how far you slide your palm (palm widths) before a button highlights

    // ---------- Hub: page flick ----------
    FLICK_SPEED: 200,      // wrist twist faster than this (degrees/second) = next page. Higher = harder
    FLICK_COOLDOWN: 290,   // ignore twists for this long after a flick, so the twist back doesn't count (ms)

    // ---------- Walkie ----------
    BEND_MAX: 1.55,        // a finger counts as curled below this. Higher = counts as curled more easily
    WALKIE_ARM_MS: 400,    // how long to hold the thumbs up before the walkie appears (ms)
    PRESS_AT: 0.35,        // thumb closer than this to your index finger = pressed
    RELEASE_AT: 0.48,      // thumb farther than this = released. Keep it above PRESS_AT,
                           // or the button will flicker on and off

    // ---------- Hand lost ----------
    HUB_LOST_MS: 600,      // hand out of view this long = hub closes (ms)
    WALKIE_LOST_MS: 300,   // grip lost this long = walkie goes away (ms)

    // ---------- Smoothing (One Euro filter) ----------
    // MIN_CUTOFF: lower = steadier when your hand is still, but more lag
    // BETA: higher = catches up faster when you move quickly, but more jitter
    HUB_MIN_CUTOFF: 1.2,
    HUB_BETA: 0.02,
    WALKIE_MIN_CUTOFF: 1.5,
    WALKIE_BETA: 0.03,

    // ---------- Swipes ----------
    SWIPE_DIST: .75,       // how far your hand must travel, in palm widths. Higher = bigger swipe
    SWIPE_MS: 400,         // ...within this long (ms). Lower = must be faster
    SWIPE_COOLDOWN: 600,   // ignore new swipes for this long after one (ms)
    SWIPE_STRAIGHT: 1.6,   // the main direction must be this many times bigger than the sideways drift

    // ---------- Two-finger fold (minimize / restore) ----------
    FOLD_UP: 1.0,          // index + middle count as "pointing up" above this (palm widths)
    FOLD_DOWN: 0.45,       // ...and as "folded down" below this. Higher = a looser curl counts
    FOLD_MS: 500,          // the fold must happen within this long (ms). Higher = can fold slower
    FOLD_COOLDOWN: 1000,   // after a fold, ignore folds for this long (ms)
    FOLD_PAIR_DIFF: 0.35,  // peace sign = index + middle both up and within this much of each other (3D). It starts fold mode. Higher = easier
    FOLD_OPEN_GRACE_MS: 800, // no folds for this long after a page opens, so reaching for the cursor can't minimize it (ms)
    FOLD_GRACE_MS: 200,    // ring + pinky can loosen this long without cancelling (shaky hands)



    // ---------- Palm turn (next page) ----------
    TURN_DROP: 0.3,        // the "turn" reading must fall by this much... Lower = a smaller turn counts
    TURN_MS: 350,          // ...within this long (ms). Higher = can turn slower
    TURN_COOLDOWN: 600,    // after a turn, ignore turns for this long (ms)

    // ---------- Two-finger tilt (switch pages) ----------
    TILT_AT: 0.9,          // fingers count as pointing sideways past this (palm widths). Lower = smaller tilt
    TILT_CENTER: 0.4,      // ...and as pointing straight up below this
    TILT_MS: 500,          // the tilt must happen within this long (ms)
    TILT_COOLDOWN: 700,    // after a tilt, ignore tilts for this long (ms)

    // ---------- Hand cursor (widget pages) ----------
    POINT_STRAIGHT: 1.45,  // index counts as pointing above this (tip/knuckle distance from wrist, 3D). Lower = easier
    POINT_LEAD: 0.35,      // ...and must stick out this much farther than the middle finger. Lower = easier (too low and a peace sign counts)
    POINT_CURL: 1.6,       // ring + pinky (on average) count as curled below this. Higher = a looser curl counts
    CURSOR_SHOW_MS: 150,   // point this long before the cursor appears (ms)
    CURSOR_LOST_MS: 300,   // stop pointing this long and the cursor goes away (ms)
    CURSOR_GAIN: 2.8,      // how far the cursor moves per hand move, left/right. Higher = less reach needed
    CURSOR_GAIN_Y: 3.4,    // ...and up/down (raising your arm tires you most, so this one is bigger)
    CURSOR_CENTER_Y: 0.6,  // hand height that puts the cursor in the middle, as a fraction down the screen. Higher = rest your hand lower
    CURSOR_MIN_CUTOFF: 0.8, // cursor steadiness: lower = steadier when still or shaking, more lag on slow moves
    CURSOR_BETA: 0.03,     // cursor speed: higher = catches up faster on real moves, lets more shake through
    CURSOR_SPEED_MS: 150,  // speed is judged over this long, so a shaky hand doesn't count as moving. Higher = ignores bigger shakes (ms)
    CURSOR_DEADBAND: 8,    // while your hand is still, shakes smaller than this (px) don't move the cursor. Higher = steadier
    CURSOR_STILL_SPEED: 80, // ...the deadband fades out as your hand moves faster than this (px/s), so moves stay smooth
    PINCH_AT: 0.45,        // thumb tip to index tip closer than this (palm widths, 3D) = press
    PINCH_RELEASE: 0.65,   // ...release at most this far apart. It adapts lower if your open hand keeps thumb and index closer
    PINCH_GAP_MIN: 0.08,   // the release point never gets closer than this above PINCH_AT (stops flicker)
    PINCH_SMOOTH: 0.3,     // smooths the pinch reading: 0 = off, 0.8 = heavy. Higher = steadier, slightly slower
    PINCH_DEBOUNCE_MS: 30, // the pinch must stay closed (or open) this long to count (ms). Stops flicker
    PINCH_STEADY: 0.8,     // slows the cursor as your fingers close, so it doesn't slide off the button. 0 = off, 1 = freeze
    CLICK_SLOP: 30,        // moved less than this (px) between press and release = click, more = drag
    CURSOR_SNAP: 60,       // the cursor grabs the nearest button within this many px

    // ---------- Hub look ----------
    HUD_LINE: 2.2,         // line thickness (was 1.3). Higher = bolder
    HUD_BACKING: 0.3,     // dark outline under every line and word, so it shows in daylight. 0 = off
    HUD_PANEL: 0.25,       // how dark the button and panel boxes are. 0 = see-through
    HUD_GLOW: 0.25,        // soft glow around lines (subtle, shows most at night)

    // ---------- Distance frame ----------
    RANGE_FAR: 0.12,       // palm smaller than this (palm width / screen height) = too far: red outline
    RANGE_CLOSE: 0.35,     // palm bigger than this = too close: yellow outline. In between = green

    // ---------- Debug ----------
    SHOW_HAND: false,      // dots on your hand joints, to check things line up
    SHOW_STATE: true,      // hub state + live gesture numbers in the top-left corner
};