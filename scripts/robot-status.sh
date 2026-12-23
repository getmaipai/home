#!/usr/bin/env bash
# ROBOT-HIST-01: ask the hub for a robot's status or its stored history (docs/dev/robot-status-history.md).
#   robot-status              every robot, one line each
#   robot-status <name>       one robot: online or last seen, last power, health, and why it is probably offline
#   robot-history <name> [--since 24h|7d|<ISO time>] [--limit N] [--days] [--json]   (--days adds the daily rollups, kept a year)
# Installed under both names by `bash scripts/robot-status.sh --install`; the name it is run as picks the view.
# Reads the diagnostics key from a file and never prints it. MAIPAI_HUB_URL and MAIPAI_DIAG_KEY_FILE override the defaults.
set -euo pipefail

HUB="${MAIPAI_HUB_URL:-http://localhost:3000}"
KEY_FILE="${MAIPAI_DIAG_KEY_FILE:-$HOME/.config/maipai/diag-key}"
SELF="$(basename "$0")"
MODE=status
[ "$SELF" = "robot-history" ] && MODE=history

if [ "${1:-}" = "--install" ]; then
  BIN="${MAIPAI_BIN_DIR:-$HOME/.local/bin}"
  mkdir -p "$BIN"
  for name in robot-status robot-history; do install -m 755 "$0" "$BIN/$name"; done
  echo "Installed robot-status and robot-history in $BIN."
  exit 0
fi
if [ "${1:-}" = "--history" ]; then MODE=history; shift; fi

ROBOT=""; SINCE=""; LIMIT=""; JSON=0; DAYS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --since) SINCE="${2:-}"; shift 2 ;;
    --limit) LIMIT="${2:-}"; shift 2 ;;
    --json) JSON=1; shift ;;
    --days) DAYS=1; shift ;;
    -h|--help) sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "Unknown option $1. Run $SELF --help to see the options." >&2; exit 2 ;;
    *) ROBOT="$1"; shift ;;
  esac
done
if [ "$MODE" = history ] && [ -z "$ROBOT" ]; then
  echo "Name the robot, for example: robot-history rivet --since 24h. Run robot-status to list the robots." >&2; exit 2
fi
if [ ! -r "$KEY_FILE" ]; then
  echo "No diagnostics key at $KEY_FILE. An owner or admin makes one in Settings, Home, Engines and AI, Assistant access; save it to that file with mode 600." >&2; exit 2
fi

export RS_MODE="$MODE" RS_ROBOT="$ROBOT" RS_SINCE="$SINCE" RS_LIMIT="$LIMIT" RS_JSON="$JSON" RS_DAYS="$DAYS" RS_HUB="$HUB" RS_KEY_FILE="$KEY_FILE"
exec python3 - <<'PY'
import json, os, sys, urllib.error, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone

mode, robot, since, limit = os.environ["RS_MODE"], os.environ["RS_ROBOT"], os.environ["RS_SINCE"], os.environ["RS_LIMIT"]
hub, as_json = os.environ["RS_HUB"].rstrip("/"), os.environ["RS_JSON"] == "1"
key = open(os.environ["RS_KEY_FILE"]).read().strip()
now = datetime.now(timezone.utc)


def fail(message):
    print(message, file=sys.stderr)
    sys.exit(1)


def get(path):
    request = urllib.request.Request(hub + "/api/operator/diagnose/" + path, headers={"authorization": "Bearer " + key})
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        try:
            said = json.load(error).get("error", "")
        except Exception:
            said = ""
        if error.code == 401:
            fail("The hub refused the diagnostics key (it may have expired or been revoked). Make a new one in Settings, Home, "
                 "Engines and AI, Assistant access, and save it to " + os.environ["RS_KEY_FILE"] + ".")
        if error.code == 404 and not said:
            fail("This hub does not have the robot status routes yet. It needs a version of Home with robot status history.")
        fail(said or "The hub answered with error %d. Try again in a minute." % error.code)
    except (urllib.error.URLError, OSError):
        fail("The hub at " + hub + " did not answer. Check that Home is running, or set MAIPAI_HUB_URL to its address.")


def when(stamp):
    if not stamp:
        return "never"
    then = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    minutes = int((now - then).total_seconds() // 60)
    ago = "just now" if minutes < 1 else "%d min ago" % minutes if minutes < 120 else "%d h ago" % (minutes // 60) if minutes < 2880 else "%d days ago" % (minutes // 1440)
    return "%s (%s)" % (then.astimezone().strftime("%Y-%m-%d %H:%M"), ago)


def power(p):
    words = {"plugged": "plugged in", "battery": "on battery", "low": "low battery", "unknown": "unknown", None: "not reported"}[p.get("state")]
    extra = []
    if p.get("volts") is not None:
        extra.append("%s V" % p["volts"])
    if p.get("battery_level") is not None:
        extra.append("%d%%" % round(p["battery_level"] * 100))
    return words + (" (" + ", ".join(extra) + ")" if extra else "")


def health(h):
    if not h.get("state"):
        return "not reported"
    return h["state"] + (": " + h["note"] if h.get("note") else "")


def since_stamp(text):
    if not text:
        return None
    if text[-1] in "hd" and text[:-1].isdigit():
        span = timedelta(hours=int(text[:-1])) if text[-1] == "h" else timedelta(days=int(text[:-1]))
        return (now - span).strftime("%Y-%m-%dT%H:%M:%SZ")
    return text


POSTURES = {"upright": "upright", "tilted": "tilted", "on_side": "LYING ON ITS SIDE", "held": "being held", "falling": "FALLING"}


def position(row):
    """How the robot sits, its dock and its signal, from its pulse. Empty for a robot that sends none."""
    parts = [POSTURES.get(row.get("posture") or "", ""), {True: "on its dock", False: "off its dock"}.get(row.get("docked"), ""),
             "%s Wi-Fi" % row["signal"] if row.get("signal") else ""]
    return ", ".join(part for part in parts if part)


def program_only(status):
    # The robot's program on a computer can keep checking in after the robot itself drops off, so a check-in newer than
    # the drop is the program's. Saying "last seen just now" beside OFFLINE would be wrong.
    return bool(not status["online"] and status.get("offline_since") and status.get("last_seen") and status["last_seen"] > status["offline_since"])


def seen(status):
    if program_only(status):
        return "robot not connected since %s (its program is still reporting)" % when(status["offline_since"])
    return "last seen %s" % when(status["last_seen"])


def show(status):
    print("%s: %s" % (status["name"], "online" if status["online"] else "OFFLINE"))
    if program_only(status):
        print("  robot       not connected since %s" % when(status["offline_since"]))
        print("  program     still reporting, latest %s" % when(status["last_seen"]))
    else:
        print("  last seen   %s" % when(status["last_seen"]))
        if status.get("offline_since"):
            print("  offline     since %s" % when(status["offline_since"]))
    print("  power       %s" % power(status["power"]))
    print("  health      %s" % health(status["health"]))
    print("  state       %s" % (status.get("activity") or "not reported"))
    if position(status):
        print("  position    %s" % position(status))
    print("  versions    program %s, firmware %s" % (status.get("agent_version") or "not reported", status.get("firmware_version") or "not reported"))
    if status.get("reason_hint"):
        print("  likely why  %s" % status["reason_hint"])


name = urllib.parse.quote(robot, safe="")
if mode == "status" and not robot:
    data = get("robots")
    if as_json:
        print(json.dumps(data, indent=2))
    elif not data["robots"]:
        print("No robots are paired with this hub.")
    else:
        for status in data["robots"]:
            print("%-16s %-8s %s; %s" % (status["name"], "online" if status["online"] else "OFFLINE", seen(status), power(status["power"])))
elif mode == "status":
    data = get("robots/%s/status" % name)
    print(json.dumps(data, indent=2)) if as_json else show(data)
else:
    query = {k: v for k, v in (("since", since_stamp(since)), ("limit", limit), ("days", "1" if os.environ["RS_DAYS"] == "1" else "")) if v}
    data = get("robots/%s/history%s" % (name, "?" + urllib.parse.urlencode(query) if query else ""))
    if as_json:
        print(json.dumps(data, indent=2))
    else:
        print("%s: %d stored rows (kept %d days)" % (data["name"], len(data["entries"]), data["keep_days"]))
        for row in data["entries"]:
            then = datetime.fromisoformat(row["at"].replace("Z", "+00:00")).astimezone().strftime("%Y-%m-%d %H:%M:%S")
            extra = "; ".join(part for part in (position(row), "why: %s" % row["reason"].replace("_", " ") if row.get("reason") else "") if part)
            print("  %s  %-7s %-7s %-28s %-8s health %s%s" % (then, row["kind"], "online" if row["online"] else "offline", power(row["power"]), row.get("activity") or "-", health(row["health"]), "  [%s]" % extra if extra else ""))
        if data.get("days") is not None:
            print("%s: %d daily rollups (kept a year)" % (data["name"], len(data["days"])))
            for day in data["days"]:
                level = lambda v: "-" if v is None else "%d%%" % round(v * 100)
                print("  %s  online %5.1f h  battery %s to %s  incidents %d" % (day["day"], day["online_minutes"] / 60, level(day["min_battery"]), level(day["max_battery"]), day["incidents"]))
PY
