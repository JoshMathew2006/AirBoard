const { app, BrowserWindow, screen, session, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const { spawn } = require('child_process');

const PAGE = path.join(__dirname, 'client', 'mirror.html');
const BROWSER_PARTITION = 'persist:browser';                   // the Browser widget's own saved logins
const WEBVIEW_PARTITIONS = ['persist:claude', 'persist:milo', BROWSER_PARTITION];   // the only sessions webviews may use
const MILO_DIR = path.join(__dirname, '..', '..', 'Milo');       // ...\Projects\Milo (next to the AirBoard folder)
const MILO_OFFICE = 'http://127.0.0.1:8770/';                    // Milo's office server, on this laptop

// Milo's office key lives in the Milo folder, never in Airboard's code. Read it fresh each time.
function officeKey() {
    try {
        return fs.readFileSync(path.join(MILO_DIR, 'office_key.txt'), 'utf8').trim();
    } catch {
        console.warn("Milo office key not found: the office will open in demo mode");
        return '';
    }
}
let mainWin = null;

// ---------- the Python server (Spotify) ----------
// Starts server/main.py if nothing is on port 8000 yet (Milo may have started it already), and
// stops it again on quit, but only if it was us who started it.
const SERVER_PORT = 8000;
const SPOTIFY_LOGIN = `http://127.0.0.1:${SERVER_PORT}/spotify/login`;
let server = null;
function startServer() {
    const probe = net.connect(SERVER_PORT, '127.0.0.1');
    probe.once('connect', () => probe.destroy());          // already running: use that one
    probe.once('error', () => {
        server = spawn('python', ['-m', 'uvicorn', 'server.main:app', '--host', '127.0.0.1',
                                  '--port', String(SERVER_PORT), '--no-access-log'],
                       { cwd: __dirname, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
        server.on('error', e => console.warn("Couldn't start the Python server:", e.message));
        server.on('exit', () => { server = null; });
    });
}
app.on('will-quit', () => server?.kill());

// ---------- which screen ----------
// Opens on the laptop's built-in screen. To force another one: npm start -- --screen=1
function pickDisplay() {
    const all = screen.getAllDisplays();
    const wanted = app.commandLine.getSwitchValue('screen');
    if (wanted !== '' && all[+wanted]) return all[+wanted];
    return all.find(d => d.internal) || screen.getPrimaryDisplay();
}

// ---------- permissions: camera/mic only for our own page ----------
// Electron says yes to every permission unless told otherwise, so we say no to
// everything except camera/mic ("media"), and only for the mirror page itself.
function allowOnlyOwnCamera(ses) {
    const own = wc => !!mainWin && wc === mainWin.webContents && wc.getURL().startsWith('file://');
    const OK = ['media', 'clipboard-sanitized-write'];   // camera/mic, and copying text (the tuning panel's Export)
    ses.setPermissionRequestHandler((wc, permission, callback) => callback(OK.includes(permission) && own(wc)));
    ses.setPermissionCheckHandler((wc, permission) => OK.includes(permission) && own(wc));
}

// ---------- webviews: no Node, approved sessions only, https (or Milo's office) only ----------
app.on('web-contents-created', (_, contents) => {
    contents.on('will-attach-webview', (event, prefs, params) => {
        delete prefs.preload;            // no scripts with Node access inside a webview
        delete prefs.preloadURL;
        prefs.nodeIntegration = false;
        prefs.contextIsolation = true;
        prefs.sandbox = true;

        // Milo's office: the only plain-http page allowed, and only at this exact address
        const isOffice = params.src === MILO_OFFICE;
        if (isOffice) {
            const key = officeKey();
            if (key) params.src = MILO_OFFICE + '?key=' + encodeURIComponent(key);   // live mode
        }
        if (!(isOffice || params.src.startsWith('https://')) || !WEBVIEW_PARTITIONS.includes(params.partition)) {
            event.preventDefault();      // refuse anything else
        }
    });
    // the Browser widget goes anywhere on the web, so it gets extra rules (see lockDownBrowser)
    contents.on('did-attach-webview', (_, guest) => {
        if (guest.session === session.fromPartition(BROWSER_PARTITION)) lockDownBrowser(guest);
    });
});

// ---------- the Browser widget: any website, but only websites ----------
// On top of the webview rules above (no Node, sandboxed, no permissions at all):
//  - it can only go to http/https pages: never file:// (your files), chrome://, etc.
//  - links that want a new window open in the same view instead (no stray windows)
//  - downloads are cancelled (see app.whenReady), so no site can drop files on the laptop
const webOnly = url => /^https?:\/\//i.test(url);
function lockDownBrowser(guest) {
    guest.setWindowOpenHandler(({ url }) => {
        if (webOnly(url)) guest.loadURL(url);
        return { action: 'deny' };
    });
    const onlyWeb = (e, url) => { if (!webOnly(url)) e.preventDefault(); };
    guest.on('will-navigate', onlyWeb);
    guest.on('will-redirect', onlyWeb);
}

// ---------- the mirror window ----------
function createWindow() {
    const d = pickDisplay();
    mainWin = new BrowserWindow({
        ...d.bounds,                     // x, y, width, height of that screen
        show: false,
        backgroundColor: '#000000',
        autoHideMenuBar: true,
        webPreferences: {
            webviewTag: true,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    });
    // the mirror page itself can never be sent off to a website
    mainWin.webContents.on('will-navigate', (e, url) => {
        if (!url.startsWith('file://')) e.preventDefault();
    });
    // ...and can't open windows. The one exception is the Spotify login, which opens in your
    // normal browser (you're probably signed in there, and the password never touches Airboard)
    mainWin.webContents.setWindowOpenHandler(({ url }) => {
        if (url === SPOTIFY_LOGIN) shell.openExternal(url);
        return { action: 'deny' };
    });
    // Esc quits (handy while developing)
    mainWin.webContents.on('before-input-event', (e, input) => {
        if (input.type === 'keyDown' && input.key === 'Escape') app.quit();
    });
    mainWin.once('ready-to-show', () => {
        mainWin.setFullScreen(true);
        mainWin.show();
    });
    mainWin.loadFile(PAGE);
    // closing the mirror quits the whole app, even if a sign-in popup is still open,
    // so nothing is left running in the background holding the webcam
    mainWin.on('closed', () => app.quit());
}

// ---------- reload the page when you save a file in client/ ----------
function watchForChanges() {
    if (app.isPackaged) return;          // only while developing
    let timer = null;
    fs.watch(path.join(__dirname, 'client'), { recursive: true }, () => {
        clearTimeout(timer);             // a save can fire several events; wait for them to stop
        timer = setTimeout(() => mainWin?.webContents.reloadIgnoringCache(), 200);
    });
}

app.whenReady().then(() => {
    allowOnlyOwnCamera(session.defaultSession);
    WEBVIEW_PARTITIONS.forEach(p => allowOnlyOwnCamera(session.fromPartition(p)));
    session.fromPartition(BROWSER_PARTITION).on('will-download', e => e.preventDefault());   // no downloads
    startServer();
    createWindow();
    watchForChanges();
});

// popups (like Google sign-in) show their real web address in the title bar,
// so you can check you're on the real site before typing a password
app.on('browser-window-created', (_, win) => {
    if (win === mainWin) return;
    const showAddress = () => {
        const url = win.webContents.getURL();
        if (url.startsWith('http')) win.setTitle(new URL(url).host);
    };
    win.webContents.on('did-navigate', showAddress);
    win.webContents.on('did-navigate-in-page', showAddress);
    win.on('page-title-updated', e => e.preventDefault());
});

app.on('window-all-closed', () => app.quit());