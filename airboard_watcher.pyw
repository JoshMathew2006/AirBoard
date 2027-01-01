"""
Airboard monitor watcher (Windows).

Runs in the background. When an external monitor is plugged in, it asks
(Yes/No popup) whether to open Airboard, and on Yes runs `npm start` in the
Airboard folder. When the monitor is unplugged, it stops Airboard (optional).

Run with pythonw so no console window shows:
    pythonw airboard_watcher.pyw
"""

import ctypes
import logging
import subprocess
import time
from pathlib import Path

# ---------------- settings ----------------
AIRBOARD_DIR = Path(__file__).resolve().parent   # the folder this file is in
MONITORS_NEEDED = 2          # laptop screen + 1 external monitor
CHECK_EVERY_SEC = 2          # how often to check the monitor count
STABLE_CHECKS = 2            # count must stay the same this many checks (debounce)
STOP_ON_DISCONNECT = True    # close Airboard when the monitor is unplugged
START_IF_ALREADY_PLUGGED_IN = True  # launch at login if the monitor is already connected
LOG_FILE = Path(__file__).with_name("airboard_watcher_log.txt")
# ------------------------------------------

SM_CMONITORS = 80            # Windows system metric: number of display monitors
CREATE_NO_WINDOW = 0x08000000

# MessageBox flags: Yes/No buttons, question icon, always on top, grab focus
MB_YESNO = 0x04
MB_ICONQUESTION = 0x20
MB_TOPMOST = 0x40000
MB_SETFOREGROUND = 0x10000
IDYES = 6

logging.basicConfig(
    filename=LOG_FILE,
    level=logging.INFO,
    format="%(asctime)s  %(message)s",
)


def monitor_count() -> int:
    return ctypes.windll.user32.GetSystemMetrics(SM_CMONITORS)


def ask_to_open() -> bool:
    """Show a Yes/No popup. Returns True if the user clicks Yes."""
    answer = ctypes.windll.user32.MessageBoxW(
        None,
        "Monitor connected. Open Airboard?",
        "Airboard",
        MB_YESNO | MB_ICONQUESTION | MB_TOPMOST | MB_SETFOREGROUND,
    )
    return answer == IDYES


def start_airboard() -> subprocess.Popen:
    logging.info("Monitor connected -> running npm start in %s", AIRBOARD_DIR)
    return subprocess.Popen(
        ["npm.cmd", "start"],
        cwd=AIRBOARD_DIR,
        stdout=open(LOG_FILE.with_name("airboard_npm_log.txt"), "a"),
        stderr=subprocess.STDOUT,
        creationflags=CREATE_NO_WINDOW,
    )


def stop_airboard(proc: subprocess.Popen) -> None:
    logging.info("Monitor disconnected -> stopping Airboard (pid %s)", proc.pid)
    # /T kills the whole process tree (npm -> node/electron children)
    subprocess.run(
        ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
        capture_output=True,
        creationflags=CREATE_NO_WINDOW,
    )


def main() -> None:
    if not AIRBOARD_DIR.exists():
        logging.error("Airboard folder not found: %s", AIRBOARD_DIR)
        return

    logging.info("Watcher started. Monitors right now: %d", monitor_count())

    proc = None                  # the running npm process, if any
    launched_this_hookup = False # so closing the window yourself doesn't relaunch it
    last_seen = monitor_count()
    stable_for = STABLE_CHECKS if START_IF_ALREADY_PLUGGED_IN else 0
    if not START_IF_ALREADY_PLUGGED_IN and last_seen >= MONITORS_NEEDED:
        launched_this_hookup = True  # pretend we already handled this connection

    while True:
        count = monitor_count()

        # debounce: wait until the count holds steady
        if count == last_seen:
            stable_for += 1
        else:
            stable_for = 0
            last_seen = count

        if stable_for >= STABLE_CHECKS:
            plugged_in = count >= MONITORS_NEEDED
            running = proc is not None and proc.poll() is None

            if plugged_in and not running and not launched_this_hookup:
                # ask once per plug-in; "No" means don't ask again until unplugged
                if ask_to_open():
                    proc = start_airboard()
                else:
                    logging.info("Monitor connected -> user chose not to open Airboard")
                launched_this_hookup = True

            elif not plugged_in:
                if running and STOP_ON_DISCONNECT:
                    stop_airboard(proc)
                proc = None
                launched_this_hookup = False  # ready for the next plug-in

        time.sleep(CHECK_EVERY_SEC)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        logging.exception("Watcher crashed")
        raise