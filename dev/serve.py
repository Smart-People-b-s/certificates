"""Tiny static server that behaves like GitHub Pages: unknown paths get 404.html (with status 404)."""
import http.server, os, threading, functools

class Pages(http.server.SimpleHTTPRequestHandler):
    def send_head(self):
        path = self.translate_path(self.path)
        if os.path.isdir(path) and os.path.exists(os.path.join(path, "index.html")):
            return super().send_head()
        if not os.path.exists(path):
            self.send_response(404)
            body = open(os.path.join(self.directory, "404.html"), "rb").read()
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            import io
            return io.BytesIO(body)
        return super().send_head()
    def log_message(self, *a): pass

def start(directory, port=8765):
    handler = functools.partial(Pages, directory=directory)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv
