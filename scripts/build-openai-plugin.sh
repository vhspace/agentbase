#!/bin/sh
# Builds openai-plugin.zip for the ChatGPT directory (platform.openai.com/plugins).
set -eu
cd "$(dirname "$0")/../openai-plugin"
rm -f ../openai-plugin.zip
zip -qr ../openai-plugin.zip plugin.json mcp.json assets
echo "wrote openai-plugin.zip"
