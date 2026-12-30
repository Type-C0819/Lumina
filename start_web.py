"""Entry point for the Web-only package; no WebView2 dependency."""

from start import run

if __name__ == "__main__":
    run(web=True)
