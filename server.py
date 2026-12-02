#!/usr/bin/env python3
"""Phase-1 viewer server (stdlib only). Serves UI + index + tile files."""
import http.server
import os
import shutil
import sys
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
TILES = os.path.realpath("/home/danel/Dungeons&Dragons/tiles")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8099

MIME = {".html": "text/html", ".js": "text/javascript", ".json": "application/json",
        ".stl": "model/stl", ".png": "image/png", ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg", ".svg": "image/svg+xml", ".md": "text/plain",
        ".yaml": "text/plain", ".mov": "video/quicktime"}


class H(http.server.BaseHTTPRequestHandler):
    server_version = "dndedit/1"

    def _send(self, data, mime):
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _send_file(self, path):
        ext = os.path.splitext(path)[1].lower()
        try:
            fh = open(path, "rb")
        except OSError:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(os.path.getsize(path)))
        self.end_headers()
        shutil.copyfileobj(fh, self.wfile)
        fh.close()

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        p = u.path
        if p in ("/", "/index.html"):
            return self._send_file(os.path.join(HERE, "index.html"))
        if p == "/app.js":
            return self._send_file(os.path.join(HERE, "app.js"))
        if p == "/api/index":
            idx = os.path.join(HERE, "index.json")
            if not os.path.exists(idx):
                msg = b'{"error":"no index.json, run: python3 scan.py"}'
                self.send_response(503)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(msg)))
                self.end_headers()
                return self.wfile.write(msg)
            return self._send_file(idx)
        if p.startswith("/tiles/"):
            rel = urllib.parse.unquote(p[len("/tiles/"):])
            ap = os.path.realpath(os.path.join(TILES, rel))
            if not ap.startswith(TILES + os.sep):
                return self.send_error(403)
            if os.path.isdir(ap):
                return self.send_error(404)
            return self._send_file(ap)
        return self.send_error(404)

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), H)
    print(f"dnd-editor on http://localhost:{PORT}  tiles={TILES}", flush=True)
    srv.serve_forever()
