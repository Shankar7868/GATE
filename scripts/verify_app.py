import re, subprocess, time, urllib.request, socket

h = open("index.html", encoding="utf-8").read()
j = open("app.js", encoding="utf-8").read()
html_ids = set(re.findall(r'id="([^"]+)"', h))
js_ids = set(re.findall(r'\$\("([^"]+)"\)', j))
missing = sorted(js_ids - html_ids)
print(f"HTML IDs: {len(html_ids)} | JS $() refs: {len(js_ids)} | Missing IDs: {missing}")

def port_open(port):
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) == 0

p = None
if not port_open(8765):
    p = subprocess.Popen(
        ["python", "-m", "http.server", "8765", "--bind", "127.0.0.1"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
    )
    time.sleep(0.8)
try:
    for path in ["/", "/styles.css", "/app.js", "/data/questions.js"]:
        with urllib.request.urlopen("http://127.0.0.1:8765" + path) as r:
            print(f"  GET {path:22s} -> {r.status} ({len(r.read()):,} bytes)")
finally:
    if p:
        p.terminate()
