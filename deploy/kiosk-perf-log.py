#!/usr/bin/env python3
"""Optional kiosk performance logger (Python 3 standard library only, no installs).

Runs ON the kiosk computer (for example the Raspberry Pi) and writes the numbers
from the kiosk's debug readout to log files, so slow moments can be read after the
fact instead of watched live.

Needs:
  1. Chromium started with --remote-debugging-port=9222 (add it to the kiosk's
     Chromium command line). This script only talks to 127.0.0.1, never the network.
  2. For the log files: the debug readout switched ON (kiosk > owner profile > wrench
     button > Debugging tab), because the log is read off that readout. With it off no
     log lines are written.

It also hands the computer's health (CPU temperature, throttling flags, memory,
load) to the page every 2 seconds, which the Debugging tab shows. That part works
with the readout off.

Run it:        python3 deploy/kiosk-perf-log.py
In the background: nohup python3 deploy/kiosk-perf-log.py >/dev/null 2>&1 &
Stop it:       pkill -f kiosk-perf-log.py   (or Ctrl+C if it is in the foreground)

Writes, in the home folder of the user that runs it:
  ~/kiosk-perf.log        a line every 2 s while the screen is slow, otherwise one a minute
  ~/kiosk-perf-trace.log  a 6-second browser trace summary whenever FPS stays under 40
Each file rotates to *.old at 5 MB. Read them with:  tail -f ~/kiosk-perf.log
"""
import socket, json, base64, os, struct, subprocess, urllib.request, time, datetime, collections

LOG = os.path.expanduser("~/kiosk-perf.log")
TRACE_LOG = os.path.expanduser("~/kiosk-perf-trace.log")
CAPTURE_SECONDS = 6
CAPTURE_COOLDOWN = 90


def ws_connect(url):
    host, port, path = "127.0.0.1", 9222, url.split("9222", 1)[1]
    s = socket.create_connection((host, port), timeout=90)
    key = base64.b64encode(os.urandom(16)).decode()
    s.sendall(("GET %s HTTP/1.1\r\nHost: %s:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n\r\n" % (path, host, port, key)).encode())
    buf = b""
    while b"\r\n\r\n" not in buf:
        buf += s.recv(4096)
    return s


def send(s, obj):
    data = json.dumps(obj).encode()
    hdr = bytearray([0x81])
    n = len(data)
    if n < 126:
        hdr.append(0x80 | n)
    elif n < 65536:
        hdr += bytes([0x80 | 126]) + struct.pack(">H", n)
    else:
        hdr += bytes([0x80 | 127]) + struct.pack(">Q", n)
    mask = os.urandom(4)
    s.sendall(bytes(hdr) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))


def recv_exact(s, n):
    b = b""
    while len(b) < n:
        c = s.recv(min(65536, n - len(b)))
        if not c:
            raise EOFError
        b += c
    return b


def recv(s):
    msg = b""
    while True:
        b1, b2 = recv_exact(s, 2)
        fin, ln = b1 & 0x80, b2 & 0x7F
        if ln == 126:
            ln = struct.unpack(">H", recv_exact(s, 2))[0]
        elif ln == 127:
            ln = struct.unpack(">Q", recv_exact(s, 8))[0]
        msg += recv_exact(s, ln)
        if fin:
            return json.loads(msg)


JS = """(()=>{
  const o=[...document.querySelectorAll('div[aria-hidden]')].map(d=>d.innerText).filter(t=>/FPS/.test(t))[0];
  if(!o) return null;
  const top=[...document.querySelectorAll('.fixed.inset-0,[role=dialog]')].map(e=>{const h=e.querySelector('h1,h2,h3,[aria-label]');return ((h&&(h.innerText||h.getAttribute('aria-label')))||e.className||'').toString().slice(0,40)}).join(' > ');
  const sc=[...document.querySelectorAll('div')].filter(d=>d.scrollHeight>d.clientHeight+20&&/auto|scroll/.test(getComputedStyle(d).overflowY));
  return JSON.stringify({o:o.split(String.fromCharCode(10)),ctx:top,hidden:document.hidden,
    nodes:document.getElementsByTagName('*').length,imgs:document.images.length,
    scrollers:sc.map(d=>(d.className||'').toString().slice(0,30)+':'+d.scrollTop).slice(0,3)});
})()"""


def pi_health():
    """CPU temperature, throttle flags, memory and load: things a web page cannot read."""
    h = {"at": int(time.time() * 1000)}
    try:
        h["cpuTempC"] = int(open("/sys/class/thermal/thermal_zone0/temp").read().strip()) / 1000.0
    except Exception:
        pass
    for exe in ("vcgencmd", "/usr/bin/vcgencmd", "/opt/vc/bin/vcgencmd"):
        try:
            out = subprocess.run([exe, "get_throttled"], capture_output=True, text=True, timeout=3).stdout
            if "=" in out:
                h["throttled"] = out.split("=", 1)[1].strip()
                break
        except Exception:
            continue
    try:
        mem = {}
        for line in open("/proc/meminfo"):
            k, v = line.split(":", 1)
            mem[k] = int(v.split()[0])
        h["memTotalMb"] = mem["MemTotal"] // 1024
        h["memUsedMb"] = (mem["MemTotal"] - mem["MemAvailable"]) // 1024
    except Exception:
        pass
    try:
        h["load1"] = round(os.getloadavg()[0], 2)
        h["uptimeMin"] = int(float(open("/proc/uptime").read().split()[0]) / 60)
    except Exception:
        pass
    return h


def log(path, line):
    try:
        if os.path.exists(path) and os.path.getsize(path) > 5_000_000:
            os.replace(path, path + ".old")
    except OSError:
        pass
    with open(path, "a") as f:
        f.write(line + "\n")


def capture(s, nextid, ctx):
    """Record a short browser trace, keep only a summary of where the time went."""
    def call(method, params=None):
        i = nextid()
        send(s, {"id": i, "method": method, "params": params or {}})
        return i

    i = call("Tracing.start", {"categories": "devtools.timeline,cc,gpu,blink", "transferMode": "ReportEvents"})
    while True:
        r = recv(s)
        if r.get("id") == i:
            break
    time.sleep(CAPTURE_SECONDS)
    call("Tracing.end")
    events = []
    while True:
        r = recv(s)
        if r.get("method") == "Tracing.dataCollected":
            events.extend(r["params"]["value"])
        elif r.get("method") == "Tracing.tracingComplete":
            break
    dur = collections.Counter()
    cnt = collections.Counter()
    icon_requests = set()
    other_requests = collections.Counter()
    for e in events:
        name = e.get("name", "")
        if e.get("ph") == "X" and "dur" in e:
            dur[name] += e["dur"]
            cnt[name] += 1
        elif name == "ResourceSendRequest":
            url = (e.get("args", {}).get("data", {}) or {}).get("url", "")
            if "/icons/" in url:
                icon_requests.add(url)
            elif url:
                other_requests[url.split("?")[0][-40:]] += 1
    skip = {"RunTask", "ThreadControllerImpl::RunTask", "ThreadPool_RunTask"}
    top = [(n, d) for n, d in dur.most_common(40) if n not in skip][:14]
    lines = ["== trace %s ctx=[%s] events=%d" % (datetime.datetime.now().strftime("%H:%M:%S"), ctx, len(events))]
    lines.append("   top by total time: " + "; ".join("%s %dms x%d" % (n, d / 1000, cnt[n]) for n, d in top))
    lines.append("   icon image requests during capture: %d  other requests: %s" % (len(icon_requests), dict(other_requests.most_common(4))))
    for l in lines:
        log(TRACE_LOG, l)


def session():
    pages = [p for p in json.load(urllib.request.urlopen("http://127.0.0.1:9222/json")) if p.get("type") == "page"]
    s = ws_connect(pages[0]["webSocketDebuggerUrl"])
    counter = [0]

    def nextid():
        counter[0] += 1
        return counter[0]

    def ev(expr):
        i = nextid()
        send(s, {"id": i, "method": "Runtime.evaluate", "params": {"expression": expr, "returnByValue": True}})
        while True:
            r = recv(s)
            if r.get("id") == i:
                return r.get("result", {}).get("result", {}).get("value")

    log(LOG, "# connected %s" % datetime.datetime.now().isoformat(timespec="seconds"))
    last_beat = 0
    last_capture = 0
    low_streak = 0
    while True:
        time.sleep(2)
        ev("window.__roostHealth=" + json.dumps(pi_health()))
        raw = ev(JS)
        if not raw:
            continue
        d = json.loads(raw)
        o = d["o"]
        kv = {o[i]: o[i + 1] for i in range(0, 14, 2) if i + 1 < len(o)}
        fps = int(kv.get("FPS", "0") or 0)
        worst = int((kv.get("Worst frame", "0 ms").split()[0]) or 0)
        slow = int(kv.get("Slow frames (5s)", "0") or 0)
        lt = kv.get("Long tasks (10s)", "0 / 0 ms")
        ltn = int(lt.split("/")[0].strip() or 0)
        now = time.time()
        bad = fps < 45 or worst > 100 or slow > 0 or ltn > 0
        if bad or now - last_beat > 60:
            last_beat = now
            log(LOG, "%s %s fps=%d worst=%dms slow=%d longtasks=[%s] heap=%s nodes=%s imgs=%s scroll=%s ctx=[%s]" % (
                datetime.datetime.now().strftime("%H:%M:%S"), "SLOW" if bad else "ok  ",
                fps, worst, slow, lt, kv.get("JS heap", "?"), d.get("nodes"), d.get("imgs"), d.get("scrollers"), d["ctx"]))
        low_streak = low_streak + 1 if fps < 40 else 0
        if low_streak >= 2 and now - last_capture > CAPTURE_COOLDOWN:
            last_capture = now
            low_streak = 0
            try:
                capture(s, nextid, d["ctx"])
            except Exception as e:
                log(TRACE_LOG, "# capture failed: %s %s" % (type(e).__name__, e))
                raise


while True:
    try:
        session()
    except Exception as e:
        try:
            log(LOG, "# lost connection: %s" % type(e).__name__)
        except Exception:
            pass
        time.sleep(10)
