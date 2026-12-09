import glob, json, os, threading, time
from http.server import BaseHTTPRequestHandler, HTTPServer

SHARED_FILE = "/shared/docker_targets.json"

def scan_containers():
    entries = []
    for cfg in glob.glob("/var/lib/docker/containers/*/config.v2.json"):
        try:
            with open(cfg, "r", encoding="utf-8") as f:
                data = json.load(f)
            full_id = data.get("ID", "")
            cid = full_id[:12]
            name = data.get("Name", "").lstrip("/")
            if full_id and cid and name:
                entries.append((full_id, cid, name))
        except Exception:
            pass
    return entries

def sync_promtail_targets():
    last_payload = ""
    while True:
        entries = scan_containers()
        targets = [
            {
                "targets": ["localhost"],
                "labels": {
                    "job": "docker",
                    "container_id": cid,
                    "container_name": name,
                    "__path__": f"/var/lib/docker/containers/{full_id}/{full_id}-json.log",
                },
            }
            for full_id, cid, name in entries
        ]
        payload = json.dumps(targets, indent=2)
        if payload != last_payload and os.path.isdir("/shared"):
            tmp_path = SHARED_FILE + ".tmp"
            with open(tmp_path, "w", encoding="utf-8") as f:
                f.write(payload)
            os.replace(tmp_path, SHARED_FILE)
            last_payload = payload
        time.sleep(10)

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        lines = [
            "# HELP docker_container_name_info Mapeo de ID corto a nombre de contenedor",
            "# TYPE docker_container_name_info gauge",
        ]
        for _, cid, name in scan_containers():
            lines.append(f'docker_container_name_info{{container_id="{cid}",container_name="{name}"}} 1')
        body = ("\n".join(lines) + "\n").encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; version=0.0.4")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format, *args):
        pass

if __name__ == "__main__":
    threading.Thread(target=sync_promtail_targets, daemon=True).start()
    HTTPServer(("0.0.0.0", 9101), Handler).serve_forever()
