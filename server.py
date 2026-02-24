#!/usr/bin/env python3
"""
Minimal dev server for Festival Playlist Builder.
Serves index.html for all routes (SPA-style) so /callback works for Spotify OAuth.
"""
import http.server
import socketserver
import os

PORT = 8080
STATIC_DIR = os.path.join(os.path.dirname(__file__), 'static')

class SPAHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=STATIC_DIR, **kwargs)

    def do_GET(self):
        # Serve index.html for all paths (handles /callback for Spotify OAuth)
        requested = self.path.split('?')[0]
        full_path = os.path.join(STATIC_DIR, requested.lstrip('/'))

        if os.path.isfile(full_path):
            super().do_GET()
        else:
            # Fall back to index.html (SPA routing)
            self.path = '/index.html'
            super().do_GET()

    def log_message(self, format, *args):
        print(f"  {self.address_string()} → {format % args}")

socketserver.TCPServer.allow_reuse_address = True

if __name__ == '__main__':
    with socketserver.TCPServer(('127.0.0.1', PORT), SPAHandler) as httpd:
        print(f"\n🎸 Festival Playlist Builder")
        print(f"   Running at: http://127.0.0.1:{PORT}")
        print(f"   Callback:   http://127.0.0.1:{PORT}/callback")
        print(f"   Press Ctrl+C to stop\n")
        httpd.serve_forever()
