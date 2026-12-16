#!/usr/bin/env python3
"""Build the .mcpb bundle (a zip with manifest.json + the server files).

    python3 scripts/build-mcpb.py            -> dist/x402-router-mcp.mcpb

The MCPB artifact is what the official MCP Registry points at:
    registryType "mcpb", identifier <release asset URL>, fileSha256 <hash>
"""
import hashlib
import json
import os
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "dist")
BUNDLE = os.path.join(OUT_DIR, "x402-router-mcp.mcpb")

FILES = [
    ("mcpb/manifest.json", "manifest.json"),
    ("index.js", "index.js"),
    ("package.json", "package.json"),
    ("src/config.js", "src/config.js"),
    ("src/mcpServer.js", "src/mcpServer.js"),
    ("src/routerClient.js", "src/routerClient.js"),
    ("src/tools.js", "src/tools.js"),
    ("README.md", "README.md"),
]


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    with zipfile.ZipFile(BUNDLE, "w", zipfile.ZIP_DEFLATED) as zf:
        for src, arc in FILES:
            zf.write(os.path.join(ROOT, src), arc)
    with open(BUNDLE, "rb") as fh:
        digest = hashlib.sha256(fh.read()).hexdigest()
    size = os.path.getsize(BUNDLE)
    print(json.dumps({"bundle": BUNDLE, "bytes": size, "sha256": digest}, indent=2))


if __name__ == "__main__":
    main()
