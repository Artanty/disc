"""Public pages — the pages Google's OAuth branding asks for. {{base}} becomes
the API prefix so links work under /disc too."""
import os

import flask

import config


def _page(name):
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", name)
    with open(path, "r", encoding="utf-8") as fh:
        return fh.read().replace("{{base}}", config.API_PREFIX)


def register(app):
    @app.get("/")
    def home():
        return flask.Response(_page("index.html"), mimetype="text/html")

    @app.get("/privacy")
    def privacy():
        return flask.Response(_page("privacy.html"), mimetype="text/html")

    @app.get("/terms")
    def terms():
        return flask.Response(_page("terms.html"), mimetype="text/html")

    @app.get("/robots.txt")
    def robots():
        return flask.Response(
            "User-agent: *\nAllow: /\nSitemap: https://disc-ror-gdapi.website/sitemap.xml\n",
            mimetype="text/plain",
        )

    @app.get("/sitemap.xml")
    def sitemap():
        base = "https://disc-ror-gdapi.website"
        urls = "".join(
            f"  <url><loc>{base}{p}</loc></url>\n" for p in ("/", "/privacy", "/terms")
        )
        body = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
            f"{urls}</urlset>\n"
        )
        return flask.Response(body, mimetype="application/xml")
